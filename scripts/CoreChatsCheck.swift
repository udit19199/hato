import Foundation

@main
struct CoreChatsCheck {
  static var failures = 0
  static let crew = [
    "brook", "chopper", "franky", "jinbei", "luffy", "nami", "robin", "sanji", "sonnet", "usopp",
    "zoro",
  ]
  // The only prompt this check sends. The bots have shell tools against real
  // files, so it asks for nothing that changes, sends or deletes anything.
  static let question =
    "Luffy, who owns job applications? Ask them in this chat to say in one line what they track."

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
    let environment = ProcessInfo.processInfo.environment
    guard let workspace = environment["MAESTRO_WORKSPACE"],
      let evidencePath = environment["MAESTRO_EVIDENCE"]
    else { fatalError("Run through check-core-chats.sh") }
    let evidence = URL(fileURLWithPath: evidencePath, isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    // The real Relay model, and the real workspace; set before BotLibrary loads.
    UserDefaults.standard.set("relay/grok-4.20-0309-reasoning", forKey: "pi_model")
    UserDefaults.standard.set(workspace, forKey: "workspace_dir")

    let store = ConversationStore.shared
    store.load()

    // 1. The app lists every bot file of the workspace.
    let library = BotLibrary.shared
    print("bots loaded from \(BotLibrary.agentsDirectory.path):")
    for bot in library.bots {
      print("  \(bot.name)  \(bot.id.uuidString)  \(bot.file?.lastPathComponent ?? "")")
    }
    let stems = Set(library.bots.compactMap { $0.file?.deletingPathExtension().lastPathComponent })
    let missing = crew.filter { !stems.contains($0) }
    check(
      "the app lists all eleven crew bots", missing.isEmpty,
      "\(library.bots.count) bots\(missing.isEmpty ? "" : ", missing: \(missing.joined(separator: ", "))")")
    guard let luffy = library.bots.first(where: { $0.file?.lastPathComponent == "luffy.md" }),
      let nami = library.bots.first(where: { $0.file?.lastPathComponent == "nami.md" })
    else { exit(1) }

    // 2. A broken core link must surface in the chat, not vanish. Nothing
    // reaches a model here: the core never starts.
    CoreClient.coreDirectoryOverride = base.appendingPathComponent("no-such-core", isDirectory: true)
    let broken = store.createConversation(bot: luffy)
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

    // 3. Group of Luffy and Nami: Luffy answers the user, hands over with an
    // @mention, Nami replies. One attempt: a failed run ends the wait.
    let group = store.createConversation(bot: luffy, extraBotIDs: [nami.id])
    check(
      "a new chat works in the workspace folder",
      store.conversation(id: group.id)?.workingDirectory == workspace,
      store.conversation(id: group.id)?.workingDirectory ?? "none")
    struct Timing {
      var bot: String
      var started: Double
      var firstText: Double?
      var ended: Double?
    }
    var timings: [UUID: Timing] = [:]
    var order: [UUID] = []
    var peakRSS = 0
    let sent = Date()
    await PiSessions.shared.sendMessage(conversationID: group.id, text: question)

    func assistants() -> [StoredMessage] {
      (store.conversation(id: group.id)?.messages ?? []).filter { $0.role == .assistant }
    }
    func finished(_ message: StoredMessage) -> Bool {
      message.status == .completed || message.status == .failed
    }
    /// Nami's finished reply that comes after a finished Luffy message mentioning her.
    func namiReply() -> StoredMessage? {
      let all = assistants()
      guard let ask = all.firstIndex(where: {
        $0.botID == luffy.id && finished($0) && $0.content.localizedCaseInsensitiveContains("@nami")
      }) else { return nil }
      return all[(ask + 1)...].first { $0.botID == nami.id && finished($0) }
    }
    var ticks = 0
    var quiet = 0
    while ticks < 9000 {  // 15 minutes
      let elapsed = Date().timeIntervalSince(sent)
      for message in assistants() {
        if timings[message.id] == nil {
          timings[message.id] = Timing(
            bot: library.bot(id: message.botID ?? UUID())?.name ?? "?", started: elapsed)
          order.append(message.id)
        }
        if timings[message.id]?.firstText == nil, !message.content.isEmpty {
          timings[message.id]?.firstText = elapsed
        }
        if timings[message.id]?.ended == nil, finished(message) {
          timings[message.id]?.ended = elapsed
        }
      }
      if ticks % 20 == 0 { peakRSS = max(peakRSS, nodeChildren().first?.1 ?? 0) }
      if assistants().contains(where: { $0.status == .failed }) { break }
      // After Nami's reply, give the thread up to a minute to go quiet (5 s
      // with no run), so the transcript holds whatever else was said.
      if namiReply() != nil {
        quiet = PiSessions.shared.isRunning(conversationID: group.id) ? 0 : quiet + 1
        if quiet >= 50 { break }
        if let end = timings.values.filter({ $0.bot == nami.name }).compactMap(\.ended).min(),
          elapsed - end > 60
        { break }
      }
      try await Task.sleep(nanoseconds: 100_000_000)
      ticks += 1
    }
    let total = Date().timeIntervalSince(sent)
    let reply = namiReply()
    let failed = assistants().first { $0.status == .failed }
    check(
      "Luffy @mentions Nami and Nami replies in the group",
      reply?.status == .completed && reply?.content.isEmpty == false && failed == nil,
      failed.map { "a run failed: \($0.failure ?? "no reason given")" }
        ?? "\(reply?.status.rawValue ?? "no reply from Nami"): \(reply?.content.prefix(80) ?? "")")

    // 4. Everything ran through a single node process.
    let children = nodeChildren()
    check("only one node child process exists", children.count == 1, "count: \(children.count)")
    let rss = children.first?.1 ?? 0
    peakRSS = max(peakRSS, rss)

    // 5. Evidence: the whole transcript, timings and the node process RSS.
    let seconds = { (value: Double?) in value.map { String(format: "%.1f s", $0) } ?? "-" }
    var report = "# Crew run through the core\n\n"
    report += "- when: \(ISO8601DateFormatter().string(from: sent))\n"
    report += "- workspace: \(workspace)\n- model: relay/grok-4.20-0309-reasoning\n"
    report += "- members: \(luffy.name) (lead), \(nami.name)\n"
    report += "- bots loaded: \(library.bots.map(\.name).joined(separator: ", "))\n\n"
    report += "## Timings (seconds after the user message was sent)\n\n"
    report += "| # | bot | run started | first text | run ended |\n|---|---|---|---|---|\n"
    for (index, id) in order.enumerated() {
      guard let timing = timings[id] else { continue }
      report += "| \(index + 1) | \(timing.bot) | \(seconds(timing.started)) | \(seconds(timing.firstText)) | \(seconds(timing.ended)) |\n"
    }
    report += "\nTotal wait: \(seconds(total))\n\n"
    report += "## Node core process\n\n"
    report += "- node child processes: \(children.count)\n"
    report += "- RSS at the end of the run: \(rss) KB (\(rss / 1024) MB)\n"
    report += "- peak RSS sampled every 2 s: \(peakRSS) KB (\(peakRSS / 1024) MB)\n\n"
    report += "## Transcript\n"
    for message in store.conversation(id: group.id)?.messages ?? [] {
      let author = message.role == .user && message.botID == nil
        ? "User" : library.bot(id: message.botID ?? UUID())?.name ?? "Unknown bot"
      report += "\n### \(author) (\(message.status.rawValue))\n\n\(message.content)\n"
      if let failure = message.failure { report += "\nFailure: \(failure)\n" }
    }
    try report.write(
      to: evidence.appendingPathComponent("crew-run.md"), atomically: true, encoding: .utf8)
    print(report)

    // 6. stopAll leaves nothing running; it also shuts the server down.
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
