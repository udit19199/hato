import Combine
import Foundation

/// One event from the core process, decoded off the main thread and delivered on it.
/// `run` indexes the core's runs within a conversation; `bot` is the bot's UUID key.
/// The fields after `message` belong to the newer events (thread, ask, host,
/// routines) and default to empty so older call sites stay short.
struct CoreEvent {
  let kind: Kind
  let thread: String?
  let run: Int?
  let bot: UUID?
  let text: String?
  let error: String?
  let toolName: String?
  let toolMs: Int?
  let toolIsError: Bool
  let message: String?
  var author: String? = nil
  var title: String? = nil
  var threadKind: String? = nil
  var mode: AccessMode? = nil
  var members: [UUID] = []
  var askID: String? = nil
  var toolInput: String? = nil
  var hostID: Int? = nil
  var hostKind: String? = nil
  var hostRequest: String? = nil
  var routines: [CoreRoutine] = []

  enum Kind {
    case ready, runStart, delta, tool, runEnd, idle, message, error, died
    case thread, ask, host, routines
  }
}

/// One routine as the core reports it: a Markdown file under
/// `<workspace>/.agents/hato/routines`, with the on/off state in the core's store.
struct CoreRoutine: Identifiable {
  let id: String
  let description: String
  let enabled: Bool
}

/// The three answers to a core ask. `allowChat` lets that tool run in this chat
/// without asking again.
enum CoreAnswer: String {
  case allow, allowChat = "allow_chat", deny
}

/// The single Node core process every chat runs through. Starts lazily on the
/// first message, restarts on the next send when it died. Protocol is one JSON
/// object per line in both directions; threads and bots are keyed by strings.
@MainActor
final class CoreClient {
  static let shared = CoreClient()

  // The isolated check points this at a broken path to exercise startup errors.
  nonisolated(unsafe) static var coreDirectoryOverride: URL?

  static var coreDirectory: URL {
    coreDirectoryOverride
      ?? PiRPC.directory.deletingLastPathComponent().appendingPathComponent("core", isDirectory: true)
  }

  var onEvent: ((CoreEvent) -> Void)?

  private var process: Process?
  private var input: Pipe?
  private var stdoutBuffer = Data()
  private var botsCancellable: AnyCancellable?
  // Everything sent so far that a restarted process must replay before new ops.
  private var threadConfigs: [String: [String: Any]] = [:]
  private var threadModes: [String: AccessMode] = [:]
  private var botsSent = false

  private init() {
    botsCancellable = BotLibrary.shared.$bots
      .dropFirst()
      .receive(on: DispatchQueue.main)
      .sink { [weak self] _ in
        Task { @MainActor in self?.sendBots() }
      }
  }

  // MARK: process lifecycle

  private func serverPath() -> String {
    Self.coreDirectory.appendingPathComponent("src/server.ts").path
  }

  /// `--state` turns on the SQLite store and the control socket in the app's
  /// Application Support folder; `--workspace` the folder that holds
  /// `.agents/bots`, the routines and memory.
  private static var stateArguments: [String] {
    let state = PiRPC.directory.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
    var args = ["--state", state.path, "--workspace", BotLibrary.workspace.path]
    let memory = (UserDefaults.standard.string(forKey: "memory_dir") ?? "")
      .trimmingCharacters(in: .whitespaces)
    if !memory.isEmpty { args += ["--memory", (memory as NSString).expandingTildeInPath] }
    let mail = PiSettings.mailFile
    if FileManager.default.fileExists(atPath: mail.path) { args += ["--mail", mail.path] }
    return args
  }

  private func ensureRunning() throws {
    if let process, process.isRunning { return }
    guard FileManager.default.fileExists(atPath: serverPath()) else {
      throw PiError.message(
        "The core is not linked at \(Self.coreDirectory.path); expected a symlink to the repo's core folder.")
    }
    let process = Process()
    let input = Pipe()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    let config = PiRPC.configDirectory
    process.arguments = [
      "node", "--max-semi-space-size=1", serverPath(), "--stdio",
      "--models", config.appendingPathComponent("models.json").path,
      "--auth", config.appendingPathComponent("auth.json").path,
      "--sessions", config.appendingPathComponent("sessions", isDirectory: true).path,
      "--runs", PiRPC.directory.deletingLastPathComponent()
        .appendingPathComponent("core-runs", isDirectory: true).path,
    ] + Self.stateArguments
    process.environment = PiRPC.environment
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.standardError
    self.process = process
    self.input = input
    output.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty { return }
      // Decode off the main thread; deliver events on it.
      let lines = Self.splitLines(data)
      Task { @MainActor [weak self] in self?.receive(lines) }
    }
    process.terminationHandler = { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self else { return }
        self.process = nil
        self.input = nil
        self.botsSent = false
        self.onEvent?(CoreEvent(
          kind: .died, thread: nil, run: nil, bot: nil, text: nil, error: nil,
          toolName: nil, toolMs: nil, toolIsError: false,
          message: "The core process exited; it restarts on the next message."))
      }
    }
    try process.run()
    sendConfig()
    sendBots()
    for config in threadConfigs.values {
      write(config)
    }
    for (thread, mode) in threadModes {
      write(["op": "mode", "thread": thread, "mode": mode.rawValue])
    }
  }

  nonisolated(unsafe) private static var pendingData = Data()
  nonisolated private static let bufferLock = NSLock()

  /// Accumulates across reads; returns only the newline-terminated lines.
  /// Runs on the readability handler's queue, off the main actor.
  nonisolated private static func splitLines(_ data: Data) -> [Data] {
    bufferLock.lock()
    defer { bufferLock.unlock() }
    pendingData.append(data)
    var lines: [Data] = []
    while let newline = pendingData.firstIndex(of: 10) {
      lines.append(pendingData.subdata(in: 0..<newline))
      pendingData.removeSubrange(0...newline)
    }
    return lines
  }

  private func receive(_ lines: [Data]) {
    for line in lines {
      guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
        let ev = object["ev"] as? String
      else { continue }
      let event = CoreEvent(
        kind: [
          "ready": .ready, "run_start": .runStart, "delta": .delta, "tool": .tool,
          "run_end": .runEnd, "idle": .idle, "message": .message, "error": .error,
          "thread": .thread, "ask": .ask, "host": .host, "routines": .routines,
        ][ev] ?? .error,
        thread: object["thread"] as? String,
        run: object["run"] as? Int,
        bot: ((object["bot"] ?? object["author"]) as? String).flatMap { UUID(uuidString: $0) },
        text: object["text"] as? String,
        error: object["error"] as? String,
        toolName: (object["name"] as? String) ?? (object["tool"] as? String),
        toolMs: object["ms"] as? Int,
        toolIsError: object["isError"] as? Bool ?? false,
        message: object["message"] as? String,
        author: object["author"] as? String,
        title: object["title"] as? String,
        threadKind: object["threadKind"] as? String,
        mode: (object["mode"] as? String).flatMap { AccessMode(rawValue: $0) },
        members: (object["members"] as? [String])?.compactMap { UUID(uuidString: $0) } ?? [],
        askID: object["id"] as? String,
        toolInput: Self.prettyJSON(object["input"]),
        hostID: object["id"] as? Int,
        hostKind: object["kind"] as? String,
        hostRequest: Self.prettyJSON(object["request"]),
        routines: Self.decodeRoutines(object["routines"]))
      onEvent?(event)
    }
  }

  nonisolated private static func prettyJSON(_ value: Any?) -> String? {
    guard let value, JSONSerialization.isValidJSONObject(value),
      let data = try? JSONSerialization.data(
        withJSONObject: value, options: [.prettyPrinted, .sortedKeys])
    else { return nil }
    return String(decoding: data, as: UTF8.self)
  }

  nonisolated private static func decodeRoutines(_ value: Any?) -> [CoreRoutine] {
    (value as? [[String: Any]])?.map {
      CoreRoutine(
        id: $0["id"] as? String ?? "",
        description: $0["description"] as? String ?? "",
        enabled: $0["enabled"] as? Bool ?? false)
    } ?? []
  }

  // MARK: ops

  private func write(_ op: [String: Any]) {
    guard let input, var data = try? JSONSerialization.data(withJSONObject: op) else { return }
    data.append(10)
    try? input.fileHandleForWriting.write(contentsOf: data)
  }

  private func sendConfig() {
    write([
      "op": "config",
      "defaultModel": UserDefaults.standard.string(forKey: "pi_model") ?? "relay/claude-sonnet-5-5",
    ])
  }

  private func sendBots() {
    guard process?.isRunning == true else { return }
    // The core reads each bot file itself; the app sends only where it is. Every
    // bot also gets the workspace skills folder as a pi skill source.
    let skills = BotLibrary.skillsDirectory.path
    let hasSkills = FileManager.default.fileExists(atPath: skills)
    let bots: [[String: Any]] = BotLibrary.shared.bots.compactMap { bot in
      guard let file = bot.file else { return nil }
      var spec: [String: Any] = ["key": bot.id.uuidString, "file": file.path]
      if hasSkills { spec["skills"] = [skills] }
      return spec
    }
    write(["op": "bots", "bots": bots])
    botsSent = true
  }

  func send(thread id: String, members: [UUID], cwd: String?, title: String, mode: AccessMode) {
    var op: [String: Any] = [
      "op": "thread", "thread": id, "members": members.map(\.uuidString), "title": title,
    ]
    if let cwd { op["cwd"] = cwd }
    do {
      try ensureRunning()
      threadConfigs[id] = op
      write(op)
      setMode(thread: id, mode: mode)
    } catch { reportError(error, thread: id) }
  }

  func setMode(thread id: String, mode: AccessMode) {
    threadModes[id] = mode
    guard process?.isRunning == true else { return }
    write(["op": "mode", "thread": id, "mode": mode.rawValue])
  }

  func post(thread id: String, text: String, author: UUID?, wake: [UUID]) {
    do {
      try ensureRunning()
      var op: [String: Any] = [
        "op": "post", "thread": id, "text": text, "wake": wake.map(\.uuidString),
      ]
      if let author { op["author"] = author.uuidString }
      write(op)
    } catch { reportError(error, thread: id) }
  }

  func stop(thread id: String) {
    guard process?.isRunning == true else { return }
    write(["op": "stop", "thread": id])
  }

  func drop(thread id: String) {
    threadConfigs.removeValue(forKey: id)
    threadModes.removeValue(forKey: id)
    guard process?.isRunning == true else { return }
    write(["op": "drop", "thread": id])
  }

  func answer(id: String, decision: CoreAnswer, note: String?) {
    guard process?.isRunning == true else { return }
    var op: [String: Any] = ["op": "answer", "id": id, "decision": decision.rawValue]
    if let note, !note.isEmpty { op["note"] = note }
    write(op)
  }

  func setRoutine(id: String, enabled: Bool) {
    guard process?.isRunning == true else { return }
    write(["op": "routine", "id": id, "enabled": enabled])
  }

  func runRoutine(id: String) {
    guard process?.isRunning == true else { return }
    write(["op": "routine_run", "id": id])
  }

  /// Routines fire only while the app runs; on wake the core catches up on the
  /// slots it slept through.
  func wake() {
    guard process?.isRunning == true else { return }
    write(["op": "wake"])
  }

  func hostResult(id: Int, result: Any) {
    guard process?.isRunning == true else { return }
    write(["op": "host_result", "id": id, "result": result])
  }

  func shutdown() {
    guard process?.isRunning == true else { return }
    write(["op": "shutdown"])
  }

  private func reportError(_ error: Error, thread: String?) {
    onEvent?(CoreEvent(
      kind: .error, thread: thread, run: nil, bot: nil, text: nil, error: error.localizedDescription,
      toolName: nil, toolMs: nil, toolIsError: false, message: error.localizedDescription))
  }
}
