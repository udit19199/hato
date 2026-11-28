import Foundation

@main
struct CoreChatsCheck {
  static var failures = 0

  @MainActor static func check(_ label: String, _ ok: Bool, _ detail: String = "") {
    print("\(ok ? "PASS" : "FAIL"): \(label)\(detail.isEmpty ? "" : " — \(detail)")")
    if !ok { failures += 1 }
  }

  /// Child processes of this check whose command is node, as (pid, rssKB).
  static func nodeChildren() -> [(Int, Int)] {
    let ps = Process()
    let pipe = Pipe()
    ps.executableURL = URL(fileURLWithPath: "/bin/ps")
    ps.arguments = ["-eo", "pid=,ppid=,rss=,comm="]
    ps.standardOutput = pipe
    try? ps.run()
    // Drain before waiting: ps output can exceed the pipe buffer, and waiting
    // first deadlocks both processes.
    let text = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    ps.waitUntilExit()
    let mine = ProcessInfo.processInfo.processIdentifier
    return text.split(separator: "\n").compactMap { line in
      let parts = line.split(separator: " ", omittingEmptySubsequences: true)
      guard parts.count >= 4, Int(parts[1]) == Int(mine), parts[3].contains("node") else { return nil }
      return (Int(parts[0]) ?? 0, Int(parts[2]) ?? 0)
    }
  }

  @MainActor static func main() async throws {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Maestro")
    precondition(base.path.hasPrefix("/tmp/maestro-core-chats."), "Run through check-core-chats.sh")
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    // The check talks to the real Relay model the app defaults to in production.
    UserDefaults.standard.set("relay/grok-4.20-0309-reasoning", forKey: "pi_model")

    let store = ConversationStore.shared
    store.load()
    let fast = ExecutionChoice.pi(provider: "relay", model: "grok-4.20-0309-reasoning")
    let helperID = try BotLibrary.shared.importBot(
      BotDefinition(
        name: "Helper", systemPrompt: "You are Helper. You answer questions briefly.",
        execution: fast))
    let workerID = try BotLibrary.shared.importBot(
      BotDefinition(
        name: "Worker",
        systemPrompt: "You are Worker. Always reply in exactly five words, nothing else.",
        execution: fast))

    // 0. A broken core link must surface in the chat, not vanish: sending with the
    // override pointed at a path that does not exist fails one assistant reply.
    CoreClient.coreDirectoryOverride = base.appendingPathComponent("no-such-core", isDirectory: true)
    let broken = store.createConversation(bot: BotLibrary.shared.bot(id: helperID)!)
    await PiSessions.shared.sendMessage(conversationID: broken.id, text: "hello")
    var brokenWait = 0
    while brokenWait < 100 {
      if let last = store.conversation(id: broken.id)?.messages.last,
        last.role == .assistant, last.status == .failed
      { break }
      try await Task.sleep(nanoseconds: 100_000_000)
      brokenWait += 1
    }
    let brokenReply = store.conversation(id: broken.id)?.messages.last
    let brokenCount = store.conversation(id: broken.id)?.messages.filter {
      $0.role == .assistant && $0.status == .failed
    }.count ?? 0
    check(
      "a missing core produces one failed assistant message that mentions the core",
      brokenReply?.status == .failed && brokenCount == 1
        && (brokenReply?.failure?.localizedStandardContains("core") ?? false),
      "\(brokenReply?.failure ?? "no failure") (failed replies: \(brokenCount))")
    CoreClient.coreDirectoryOverride = nil

    // 1. One-bot chat: a non-empty reply streamed through the core.
    let solo = store.createConversation(bot: BotLibrary.shared.bot(id: helperID)!)
    await PiSessions.shared.sendMessage(
      conversationID: solo.id, text: "Say the word banana and nothing else.")
    var waited = 0
    while waited < 1200 {
      let messages = store.conversation(id: solo.id)?.messages ?? []
      if let reply = messages.last(where: { $0.role == .assistant }),
        reply.status == .completed || reply.status == .failed
      { break }
      try await Task.sleep(nanoseconds: 100_000_000)
      waited += 1
    }
    let soloReply = store.conversation(id: solo.id)?.messages.last(where: { $0.role == .assistant })
    check(
      "one-bot chat gets a non-empty reply through the core",
      soloReply?.status == .completed && soloReply?.content.isEmpty == false,
      "\(soloReply?.status.rawValue ?? "none"): \(soloReply?.content.prefix(60) ?? "")")

    // 2. Group: Helper hands Worker a five-word task by @mention; Worker answers.
    let group = store.createConversation(
      bot: BotLibrary.shared.bot(id: helperID)!, extraBotIDs: [workerID])
    await PiSessions.shared.sendMessage(
      conversationID: group.id,
      text: "@Helper Hand Worker this task with an @mention in your final reply: say hi to Udit in five words.")
    waited = 0
    var workerReply: StoredMessage?
    while waited < 2400 {
      let messages = store.conversation(id: group.id)?.messages ?? []
      workerReply = messages.last(where: { $0.role == .assistant && $0.botID == workerID })
      if let reply = workerReply, reply.status == .completed || reply.status == .failed,
        !PiSessions.shared.isRunning(conversationID: group.id)
      { break }
      try await Task.sleep(nanoseconds: 100_000_000)
      waited += 1
    }
    check(
      "group hand-off by @mention ends with a reply from Worker",
      workerReply?.status == .completed && workerReply?.content.isEmpty == false,
      "\(workerReply?.status.rawValue ?? "none"): \(workerReply?.content.prefix(60) ?? "")")

    // 3. Both chats run through a single node process.
    let children = nodeChildren()
    check(
      "only one node child process exists for both chats", children.count == 1,
      "count: \(children.count)")

    // 4. stopAll leaves nothing running. Measured before it: stopAll shuts the
    // server down, so afterwards there is no process left to measure.
    let rss = nodeChildren().first?.1 ?? 0
    print("node core RSS before stopAll: \(rss) KB (\(rss / 1024) MB)")
    PiSessions.shared.stopAll()
    try await Task.sleep(nanoseconds: 500_000_000)
    check("after stopAll, no run is left", PiSessions.shared.runs.isEmpty, "runs: \(PiSessions.shared.runs.count)")

    CoreClient.shared.shutdown()
    // A surviving server inherits this process's output pipe and would hold it
    // open forever; give the shutdown op a moment, then end anything left.
    try? await Task.sleep(nanoseconds: 1_000_000_000)
    for (pid, _) in nodeChildren() { kill(Int32(pid), SIGTERM) }
    if failures > 0 { exit(1) }
  }
}
