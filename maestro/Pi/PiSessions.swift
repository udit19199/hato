import Combine
import Foundation

@MainActor
final class PiSessions: ObservableObject {
  static let shared = PiSessions()

  struct Approval {
    let requestID: String
    let title: String
    let message: String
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

  /// The single-core-process path is the default; use_core false keeps the
  /// one-pi-process-per-chat runtime untouched.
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
  func isRunning(conversationID: UUID) -> Bool { runs[conversationID] != nil }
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
      CoreClient.shared.stop(thread: id)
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
      try worker(id)?.send(.approval(id: approval.requestID, allowed: allowed))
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
    if useCore {
      guard text?.isEmpty != true, let conversation = store.conversation(id: conversationID),
        let text
      else { return }
      store.appendMessage(
        to: conversationID, message: StoredMessage(role: .user, content: text, botID: sender))
      let speakers = speakers ?? Self.mentioned(in: text, conversation)
      // Workspace skills resolve against the conversation's folder, so they are
      // per thread; machine and bundled skills already went with the bots op.
      var threadSkills: [UUID: [String]] = [:]
      for member in conversation.memberIDs {
        guard let bot = BotLibrary.shared.bot(id: member) else { continue }
        let paths = bot.skills.compactMap { source -> String? in
          guard case .workspace = source else { return nil }
          return source.resolve(botID: bot.id, workspaceRoot: conversation.workingDirectory)
        }
        if !paths.isEmpty { threadSkills[member] = paths }
      }
      CoreClient.shared.send(
        thread: conversationID, members: conversation.memberIDs,
        cwd: conversation.workingDirectory, skills: threadSkills)
      CoreClient.shared.post(thread: conversationID, text: text, author: sender, wake: speakers)
      return
    }
    guard text?.isEmpty != true, !isRunning(conversationID: conversationID),
      let conversation = store.conversation(id: conversationID)
    else { return }
    let speakers = speakers ?? Self.mentioned(in: text ?? "", conversation)
    guard let bot = BotLibrary.shared.bot(id: speakers[0]) else { return }
    let id = conversationID
    if let text {
      store.appendMessage(to: id, message: StoredMessage(role: .user, content: text, botID: sender))
    }
    if speakers.count > 1 {
      inbox[id, default: []].insert(
        Turn(text: nil, speakers: Array(speakers.dropFirst()), hops: hops), at: 0)
    }
    let prompt =
      conversation.isGroup
      ? Self.unseen(by: bot.id, in: store.conversation(id: id)!) : text ?? ""
    let response = StoredMessage(
      role: .assistant, content: "", botID: bot.id, status: .streaming)
    runs[id] = Run(messageID: response.id, botID: bot.id, hops: hops)
    store.appendMessage(to: id, message: response)
    do {
      let worker: PiRPC
      if let existing = processes[id]?[bot.id], existing.process.isRunning {
        worker = existing
      } else {
        worker = try PiRPC(
          bot: bot, workingDirectory: conversation.workingDirectory, conversationID: id,
          allowMCP: conversation.allowsMCP, inGroup: conversation.isGroup)
        processes[id, default: [:]][bot.id] = worker
        worker.onEvent = { [weak self, weak worker] event in
          guard let self, self.processes[id]?[bot.id] === worker else { return }
          self.receive(event, id: id)
        }
        worker.onFailure = { [weak self, weak worker] message in
          guard let self, self.processes[id]?[bot.id] === worker else { return }
          self.fail(id, message)
        }
        worker.onExit = { [weak self, weak worker] in
          guard let self, self.processes[id]?[bot.id] === worker else { return }
          self.processes[id]?[bot.id] = nil
          guard self.runs[id]?.botID == bot.id else { return }
          self.finish(id, status: .failed, failure: "Pi exited before completing the request.")
        }
        try worker.start()
      }
      try worker.send(.prompt(id: UUID().uuidString, message: prompt))
    } catch { fail(id, error.localizedDescription) }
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
            requestID: requestID, title: event.title ?? "Approve change",
            message: event.message?.text ?? ""))
      } else if event.method == "notify", let text = event.message?.text,
        let handoff = try? JSONDecoder().decode(Handoff.self, from: Data(text.utf8))
      {
        deliver(handoff.handoff, from: id)
      } else if event.method == "input", event.title == "maestro.calendar" {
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

  private func receiveCore(_ event: CoreEvent) {
    switch event.kind {
    case .runStart:
      guard let id = event.thread, let runIndex = event.run, let bot = event.bot else { return }
      let response = StoredMessage(role: .assistant, content: "", botID: bot, status: .streaming)
      coreRuns[id, default: [:]][runIndex] = Run(messageID: response.id, botID: bot)
      ConversationStore.shared.appendMessage(to: id, message: response)
      reflectCoreRuns(id)
    case .delta:
      guard let id = event.thread, let runIndex = event.run, let delta = event.text else { return }
      coreRuns[id]?[runIndex]?.text += delta
      if let run = coreRuns[id]?[runIndex] {
        ConversationStore.shared.updateMessage(
          conversationID: id, messageID: run.messageID, content: run.text)
      }
      reflectCoreRuns(id)
    case .runEnd:
      guard let id = event.thread, let runIndex = event.run else { return }
      guard let run = coreRuns[id]?.removeValue(forKey: runIndex) else { return }
      let failure = event.error ?? run.failure
      ConversationStore.shared.updateMessage(
        conversationID: id, messageID: run.messageID,
        content: event.text?.isEmpty == false ? event.text! : run.text,
        status: failure == nil ? .completed : .failed, failure: failure)
      ConversationStore.shared.persistNow()
      reflectCoreRuns(id)
    case .idle:
      guard let id = event.thread else { return }
      reflectCoreRuns(id)
    case .died:
      for id in coreRuns.keys {
        finishCoreRuns(id, status: .failed, failure: event.message)
      }
    case .error:
      guard let id = event.thread else { return }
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
    case .ready, .tool, .message:
      break
    }
  }
}
