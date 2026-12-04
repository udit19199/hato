import Combine
import Foundation

@MainActor
final class PiSessions: ObservableObject {
  static let shared = PiSessions()

  struct Approval: Identifiable {
    let id: String
    let conversationID: UUID
    let title: String
    let message: String
    // A core ask answers allow, allow for this chat or deny with a note; the
    // old per-chat pi path only takes approve or deny.
    let isCore: Bool
  }
  enum RunPhase {
    case streaming
    case awaitingApproval(Approval)
    case settling
  }
  struct Run {
    let messageID: UUID
    let botID: UUID
    var text = ""
    var failure: String?
    var phase: RunPhase = .streaming
    // Bot-to-bot messages that led to this run; caps hand-off chains.
    var hops = 0
  }
  static let maxHops = 4

  // Keyed by conversation; one bot speaks at a time, even in a group.
  @Published private(set) var runs: [UUID: Run] = [:]
  // Core path: several bots may run in one conversation at once, so runs key by
  // (conversation, core run number). `runs` above exposes the newest active run
  // per conversation, which is all the views read.
  private var coreRuns: [UUID: [Int: Run]] = [:]

  /// The single-core-process path is the default. use_core false no longer runs
  /// anything: sendMessage answers with an error, because file bots need the core.
  var useCore: Bool {
    UserDefaults.standard.object(forKey: "use_core") == nil
      || UserDefaults.standard.bool(forKey: "use_core")
  }

  private init() {
    CoreClient.shared.onEvent = { [weak self] event in
      self?.receiveCore(event)
    }
  }
  // Conversation -> bot -> process. A group keeps one process per member.
  private var processes: [UUID: [UUID: PiRPC]] = [:]
  // Turns waiting for a busy chat, run in order when its current run ends.
  // Nil text means the line is already posted; nil speakers means route by mentions.
  private struct Turn {
    var text: String?
    var from: UUID?
    var speakers: [UUID]?
    var hops: Int
  }
  private var inbox: [UUID: [Turn]] = [:]

  func approval(for id: UUID) -> Approval? {
    guard case .awaitingApproval(let approval) = runs[id]?.phase else { return nil }
    return approval
  }
  /// Core asks waiting in a chat, plus the old pi path's one approval.
  @Published private(set) var coreAsks: [Approval] = []
  @Published private(set) var routines: [CoreRoutine] = []
  // User texts posted to the core and not yet echoed back; the echo is dropped.
  private var pendingUserPosts: [UUID: [String]] = [:]

  func approvals(for id: UUID) -> [Approval] {
    coreAsks.filter { $0.conversationID == id } + (approval(for: id).map { [$0] } ?? [])
  }

  func respond(_ approval: Approval, decision: CoreAnswer, note: String?) {
    if approval.isCore {
      coreAsks.removeAll { $0.id == approval.id }
      CoreClient.shared.answer(id: approval.id, decision: decision, note: note)
    } else {
      approve(approval.conversationID, allowed: decision != .deny)
    }
  }

  func setRoutine(_ id: String, enabled: Bool) {
    CoreClient.shared.setRoutine(id: id, enabled: enabled)
  }

  func runRoutine(_ id: String) {
    CoreClient.shared.runRoutine(id: id)
  }

  /// Snapshot mode only: fixture routines for the Settings section.
  func replaceRoutines(_ new: [CoreRoutine]) {
    routines = new
  }
  /// Snapshot mode only: conversations shown as running without a real run.
  var snapshotRunning: Set<UUID> = []

  func isRunning(conversationID: UUID) -> Bool {
    runs[conversationID] != nil || snapshotRunning.contains(conversationID)
  }
  func stopAll() {
    if useCore {
      for id in Array(coreRuns.keys) { stopConversation(id) }
      CoreClient.shared.shutdown()
      return
    }
    for id in Array(processes.keys) { stopConversation(id) }
  }
  func stopConversation(_ id: UUID) {
    if useCore {
      CoreClient.shared.stop(thread: ConversationStore.shared.conversation(id: id)?.threadID ?? id.uuidString)
      finishCoreRuns(id, status: .stopped)
      return
    }
    inbox[id] = nil
    processes.removeValue(forKey: id)?.values.forEach { $0.stop() }
    finish(id, status: .stopped)
  }
  private func worker(_ id: UUID) -> PiRPC? {
    runs[id].flatMap { processes[id]?[$0.botID] }
  }
  func approve(_ id: UUID, allowed: Bool) {
    guard let approval = approval(for: id) else { return }
    do {
      try worker(id)?.send(.approval(id: approval.id, allowed: allowed))
      runs[id]?.phase = .streaming
    } catch { fail(id, error.localizedDescription) }
  }
  /// Posts `text` (from the user, or from bot `from`) and runs the speakers one after another.
  /// In a group with no speakers given, @mentioned members answer, else the lead bot.
  func sendMessage(
    conversationID: UUID, text: String?, from sender: UUID? = nil, speakers: [UUID]? = nil,
    hops: Int = 0
  ) async {
    let store = ConversationStore.shared
    let text = text?.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text?.isEmpty != true, let conversation = store.conversation(id: conversationID),
      let text,
      // A chat whose bot file is gone is read-only.
      BotLibrary.shared.bot(id: conversation.botID) != nil
    else { return }
    store.appendMessage(
      to: conversationID, message: StoredMessage(role: .user, content: text, botID: sender))
    guard useCore else {
      // Bots are workspace files that only the core loads; the per-chat pi
      // runtime is not wired to them, and says so instead of doing nothing.
      store.appendMessage(
        to: conversationID,
        message: StoredMessage(
          role: .assistant, content: "", botID: conversation.botID, status: .failed,
          failure: "The per-chat pi runtime (use_core off) cannot run bots loaded from workspace files. "
            + "Turn the core back on: defaults delete \(Bundle.main.bundleIdentifier ?? "uditagarwal.hato") use_core"))
      store.persistNow()
      return
    }
    let speakers = speakers ?? Self.mentioned(in: text, conversation)
    // The appended message may have given the chat its title.
    let current = store.conversation(id: conversationID) ?? conversation
    CoreClient.shared.send(
      thread: current.threadID, members: current.memberIDs, cwd: current.workingDirectory,
      title: current.title, mode: current.mode)
    pendingUserPosts[conversationID, default: []].append(text)
    CoreClient.shared.post(thread: current.threadID, text: text, author: sender, wake: speakers)
  }
  /// Group members @mentioned in `text`, in the order they appear; else the lead bot.
  /// Not private: the isolated check in scripts/BotChatsCheck.swift calls it.
  static func mentioned(in text: String, _ chat: Conversation) -> [UUID] {
    guard chat.isGroup else { return [chat.botID] }
    let found = chat.memberIDs.compactMap { id -> (String.Index, UUID)? in
      guard let name = BotLibrary.shared.bot(id: id)?.name,
        let range = mentionRange(of: name, in: text)
      else { return nil }
      return (range.lowerBound, id)
    }
    return found.isEmpty ? [chat.botID] : found.sorted { $0.0 < $1.0 }.map(\.1)
  }
  /// Where `@name` appears as a whole word, so "@Al" does not match a bot named "Alex".
  private static func mentionRange(of name: String, in text: String) -> Range<String.Index>? {
    let joins = { (character: Character?) in
      character.map { $0.isLetter || $0.isNumber || $0 == "_" } ?? false
    }
    var search = text.startIndex..<text.endIndex
    while let range = text.range(of: "@" + name, options: .caseInsensitive, range: search) {
      let before = range.lowerBound == text.startIndex
        ? nil : text[text.index(before: range.lowerBound)]
      let after = range.upperBound == text.endIndex ? nil : text[range.upperBound]
      if !joins(before) && !joins(after) { return range }
      search = range.upperBound..<text.endIndex
    }
    return nil
  }
  /// The group lines a member has not seen: everything after its own last reply.
  private static func unseen(by botID: UUID, in chat: Conversation) -> String {
    let name = { (id: UUID?) in id.flatMap { BotLibrary.shared.bot(id: $0)?.name } ?? "User" }
    let start =
      chat.messages.lastIndex { $0.role == .assistant && $0.botID == botID }.map { $0 + 1 } ?? 0
    let lines = chat.messages[start...].filter { !$0.content.isEmpty }.map {
      "\(name($0.botID)): \($0.content)"
    }
    let members = chat.memberIDs.map(name).joined(separator: ", ")
    return "Group chat with \(members). New messages since your last reply:\n\n"
      + lines.joined(separator: "\n\n")
  }
  private func fail(_ id: UUID, _ message: String) {
    if let bot = runs[id]?.botID { processes[id]?.removeValue(forKey: bot)?.stop() }
    finish(id, status: .failed, failure: message)
  }
  private func finish(_ id: UUID, status: MessageStatus, failure: String? = nil) {
    guard let run = runs.removeValue(forKey: id) else { return }
    ConversationStore.shared.updateMessage(
      conversationID: id, messageID: run.messageID, content: run.text,
      status: status, failure: failure ?? run.failure)
    ConversationStore.shared.persistNow()
    if var queued = inbox[id], !queued.isEmpty {
      let next = queued.removeFirst()
      inbox[id] = queued.isEmpty ? nil : queued
      start(next, in: id)
    }
  }
  private func start(_ turn: Turn, in id: UUID) {
    Task {
      await sendMessage(
        conversationID: id, text: turn.text, from: turn.from, speakers: turn.speakers,
        hops: turn.hops)
    }
  }
  private struct Handoff: Decodable {
    let handoff: Body
    struct Body: Decodable {
      let to: String
      let message: String
    }
  }
  /// Delivers a message_bot call: into the same group when the target is a member,
  /// otherwise into the target bot's newest one-bot chat, like a DM between bots.
  private func deliver(_ handoff: Handoff.Body, from id: UUID) {
    let store = ConversationStore.shared
    guard let run = runs[id], let sender = BotLibrary.shared.bot(id: run.botID) else { return }
    guard run.hops < Self.maxHops else {
      runs[id]?.failure = "Hand-off limit (\(Self.maxHops)) reached; \(handoff.to) was not messaged."
      return
    }
    guard let target = BotLibrary.shared.bots.first(where: { $0.name == handoff.to }) else { return }
    let chat: Conversation
    var text = "Message from \(sender.name): \(handoff.message)"
    if let group = store.conversation(id: id), group.isGroup, group.memberIDs.contains(target.id) {
      chat = group
      text = "@\(target.name) \(handoff.message)"
    } else if let existing = store.conversations.first(where: {
      $0.botID == target.id && !$0.isGroup
    }) {
      chat = existing
    } else {
      let shown = store.selectedConversationID
      chat = store.createConversation(bot: target)
      store.selectConversation(shown)
    }
    let turn = Turn(text: text, from: sender.id, speakers: [target.id], hops: run.hops + 1)
    if isRunning(conversationID: chat.id) {
      inbox[chat.id, default: []].append(turn)
    } else {
      start(turn, in: chat.id)
    }
  }
  private func update(_ id: UUID) {
    guard let run = runs[id] else { return }
    ConversationStore.shared.updateMessage(
      conversationID: id, messageID: run.messageID, content: run.text)
  }
  private func receive(_ event: PiEvent, id: UUID) {
    guard runs[id] != nil else { return }
    switch event.type {
    case "message_start":
      if case .assistant(let role, _) = event.message, role == "assistant" {
        runs[id]?.text = ""
      }
    case "message_update":
      if event.assistantMessageEvent?.type == "text_delta",
        let delta = event.assistantMessageEvent?.delta
      {
        runs[id]?.text += delta
        update(id)
      }
    case "message_end":
      if case .assistant(_, let error) = event.message, let error {
        runs[id]?.failure = error
      }
    case "agent_settled":
      runs[id]?.phase = .settling
      do { try worker(id)?.send(.lastAssistantText) } catch {
        fail(id, error.localizedDescription)
      }
    case "response":
      if event.success == false {
        fail(id, event.error ?? "Pi rejected this request.")
      } else if event.id == "final", let data = event.data {
        if let text = data.text, !text.isEmpty { runs[id]?.text = text }
        finish(id, status: runs[id]?.failure == nil ? .completed : .failed)
      } else if event.data?.disposition == "handled" {
        runs[id]?.text = "Command handled."
        finish(id, status: .completed)
      }
    case "extension_ui_request":
      guard let requestID = event.id else { return }
      if event.method == "confirm" {
        runs[id]?.phase = .awaitingApproval(
          Approval(
            id: requestID, conversationID: id, title: event.title ?? "Approve change",
            message: event.message?.text ?? "", isCore: false))
      } else if event.method == "notify", let text = event.message?.text,
        let handoff = try? JSONDecoder().decode(Handoff.self, from: Data(text.utf8))
      {
        deliver(handoff.handoff, from: id)
      } else if event.method == "input", event.title == "hato.calendar" {
        let worker = worker(id)
        Task {
          let reply = await MacCalendar.handle(event.placeholder ?? "")
          do { try worker?.send(.input(id: requestID, value: reply)) } catch {
            fail(id, error.localizedDescription)
          }
        }
      } else if ["input", "editor", "select"].contains(event.method ?? "") {
        do { try worker(id)?.send(.cancelInput(id: requestID)) } catch {
          fail(id, error.localizedDescription)
        }
      }
    default: break
    }
  }

  // MARK: core path

  /// Newest active core run per conversation exposed through `runs` for the views.
  private func reflectCoreRuns(_ id: UUID) {
    let active = coreRuns[id] ?? [:]
    if let newest = active.sorted(by: { $0.key < $1.key }).last {
      runs[id] = newest.value
    } else {
      runs.removeValue(forKey: id)
    }
  }

  private func finishCoreRuns(_ id: UUID, status: MessageStatus, failure: String? = nil) {
    let active = coreRuns.removeValue(forKey: id) ?? [:]
    for run in active.values {
      ConversationStore.shared.updateMessage(
        conversationID: id, messageID: run.messageID, content: run.text,
        status: status, failure: failure ?? run.failure)
    }
    if !active.isEmpty { ConversationStore.shared.persistNow() }
    reflectCoreRuns(id)
  }

  private func conversationID(for event: CoreEvent) -> UUID? {
    event.thread.flatMap { ConversationStore.shared.conversationID(forThread: $0) }
  }

  private func receiveCore(_ event: CoreEvent) {
    switch event.kind {
    case .runStart:
      guard let id = conversationID(for: event), let runIndex = event.run, let bot = event.bot
      else { return }
      let response = StoredMessage(role: .assistant, content: "", botID: bot, status: .streaming)
      coreRuns[id, default: [:]][runIndex] = Run(messageID: response.id, botID: bot)
      ConversationStore.shared.appendMessage(to: id, message: response)
      reflectCoreRuns(id)
    case .delta:
      guard let id = conversationID(for: event), let runIndex = event.run, let delta = event.text
      else { return }
      coreRuns[id]?[runIndex]?.text += delta
      if let run = coreRuns[id]?[runIndex] {
        ConversationStore.shared.updateMessage(
          conversationID: id, messageID: run.messageID, content: run.text)
      }
      reflectCoreRuns(id)
    case .runEnd:
      guard let id = conversationID(for: event), let runIndex = event.run else { return }
      guard let run = coreRuns[id]?.removeValue(forKey: runIndex) else { return }
      let failure = event.error ?? run.failure
      ConversationStore.shared.updateMessage(
        conversationID: id, messageID: run.messageID,
        content: event.text?.isEmpty == false ? event.text! : run.text,
        status: failure == nil ? .completed : .failed, failure: failure)
      ConversationStore.shared.persistNow()
      reflectCoreRuns(id)
    case .idle:
      guard let id = conversationID(for: event) else { return }
      reflectCoreRuns(id)
    case .thread:
      guard let thread = event.thread else { return }
      let store = ConversationStore.shared
      if store.conversationID(forThread: thread) != nil {
        store.updateCoreThread(
          thread: thread, title: event.title ?? "", members: event.members,
          mode: event.mode ?? .full)
      } else {
        store.createCoreThread(
          thread: thread, title: event.title ?? "", kind: event.threadKind ?? "direct",
          members: event.members, mode: event.mode ?? .full)
      }
    case .message:
      guard let id = conversationID(for: event), let text = event.text else { return }
      if let bot = event.bot {
        // A run's own final text arrives here just before run_end, and the run
        // events already show it. A hand-off line or an answer posted back from
        // another thread has no run of its own in this chat.
        if coreRuns[id]?.values.contains(where: { $0.botID == bot }) == true { return }
        ConversationStore.shared.appendMessage(
          to: id, message: StoredMessage(role: .assistant, content: text, botID: bot))
      } else if event.author == "system" {
        ConversationStore.shared.appendMessage(
          to: id, message: StoredMessage(role: .system, content: text))
      } else {
        // The app shows its own sends at once; drop the core's echo of them.
        if consumePosted(text, in: id) { return }
        ConversationStore.shared.appendMessage(
          to: id, message: StoredMessage(role: .user, content: text))
      }
    case .ask:
      guard let id = conversationID(for: event), let askID = event.askID else { return }
      coreAsks.append(
        Approval(
          id: askID, conversationID: id, title: event.toolName ?? "Approve tool",
          message: event.toolInput ?? "", isCore: true))
    case .host:
      guard event.hostKind == "calendar", let hostID = event.hostID, let request = event.hostRequest
      else { return }
      Task {
        let reply = await MacCalendar.handle(request)
        let result = (try? JSONSerialization.jsonObject(with: Data(reply.utf8))) ?? ["error": reply]
        CoreClient.shared.hostResult(id: hostID, result: result)
      }
    case .routines:
      routines = event.routines
    case .died:
      coreAsks = []
      pendingUserPosts = [:]
      for id in coreRuns.keys {
        finishCoreRuns(id, status: .failed, failure: event.message)
      }
    case .error:
      pendingUserPosts = [:]
      guard let id = conversationID(for: event) else { return }
      if coreRuns[id]?.isEmpty == false {
        finishCoreRuns(id, status: .failed, failure: event.message)
      } else if let conversation = ConversationStore.shared.conversation(id: id) {
        // Nothing is running: a failed start (no core symlink, node missing)
        // would otherwise be invisible, so it becomes a failed reply in the chat.
        // send and post each report the same failure; only the first appends.
        let failure = event.message ?? event.error ?? "The core could not be reached."
        if let last = conversation.messages.last,
          last.role == .assistant, last.status == .failed, last.failure == failure
        { return }
        ConversationStore.shared.appendMessage(
          to: id,
          message: StoredMessage(
            role: .assistant, content: "", botID: conversation.botID,
            status: .failed, failure: failure))
        ConversationStore.shared.persistNow()
      }
    case .ready, .tool:
      break
    }
  }

  private func consumePosted(_ text: String, in id: UUID) -> Bool {
    guard var texts = pendingUserPosts[id], let index = texts.firstIndex(of: text) else {
      return false
    }
    texts.remove(at: index)
    pendingUserPosts[id] = texts.isEmpty ? nil : texts
    return true
  }
}
