import Combine
import Foundation

/// One event from the core process, decoded off the main thread and delivered on it.
/// `run` indexes the core's runs within a conversation; `bot` is the bot's UUID key.
struct CoreEvent {
  let kind: Kind
  let thread: UUID?
  let run: Int?
  let bot: UUID?
  let text: String?
  let error: String?
  let toolName: String?
  let toolMs: Int?
  let toolIsError: Bool
  let message: String?

  enum Kind {
    case ready, runStart, delta, tool, runEnd, idle, message, error, died
  }
}

/// The single Node core process every chat runs through. Starts lazily on the
/// first message, restarts on the next send when it died. Protocol is one JSON
/// object per line in both directions; bots are keyed by their app UUID.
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
      "node", serverPath(),
      "--models", config.appendingPathComponent("models.json").path,
      "--auth", config.appendingPathComponent("auth.json").path,
      "--sessions", config.appendingPathComponent("sessions", isDirectory: true).path,
      "--runs", PiRPC.directory.deletingLastPathComponent()
        .appendingPathComponent("core-runs", isDirectory: true).path,
    ]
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
      let thread = (object["thread"] as? String).flatMap { UUID(uuidString: $0) }
      let bot = (object["bot"] as? String).flatMap { UUID(uuidString: $0) }
      let event = CoreEvent(
        kind: [
          "ready": .ready, "run_start": .runStart, "delta": .delta, "tool": .tool,
          "run_end": .runEnd, "idle": .idle, "message": .message, "error": .error,
        ][ev] ?? .error,
        thread: thread,
        run: object["run"] as? Int,
        bot: bot,
        text: object["text"] as? String,
        error: object["error"] as? String,
        toolName: object["name"] as? String,
        toolMs: object["ms"] as? Int,
        toolIsError: object["isError"] as? Bool ?? false,
        message: object["message"] as? String)
      onEvent?(event)
    }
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
    let bots: [[String: Any]] = BotLibrary.shared.bots.map { bot in
      var spec: [String: Any] = [
        "key": bot.id.uuidString,
        "name": bot.name,
        "description": String(bot.systemPrompt.split(separator: "\n", maxSplits: 1).first ?? "").prefix(120).description,
        "instructions": bot.effectiveSystemPrompt,
      ]
      switch bot.execution {
      case .pi(let provider, let model):
        if let provider, !provider.isEmpty, !model.contains("/") {
          spec["model"] = provider + "/" + model
        } else {
          spec["model"] = model
        }
      case .claudeCode, nil:
        break
      }
      // Workspace skills resolve against the conversation folder, which CoreClient
      // does not know at bot-send time; machine and bundled skills resolve here.
      let paths = bot.skills.compactMap { $0.resolve(botID: bot.id, workspaceRoot: nil) }
      if !paths.isEmpty { spec["skills"] = paths }
      return spec
    }
    write(["op": "bots", "bots": bots])
    botsSent = true
  }

  func send(thread id: UUID, members: [UUID], cwd: String?, skills: [UUID: [String]] = [:]) {
    var op: [String: Any] = ["op": "thread", "thread": id.uuidString, "members": members.map(\.uuidString)]
    if let cwd { op["cwd"] = cwd }
    if !skills.isEmpty {
      op["skills"] = Dictionary(uniqueKeysWithValues: skills.map { ($0.key.uuidString, $0.value) })
    }
    do {
      try ensureRunning()
      threadConfigs[id.uuidString] = op
      write(op)
    } catch { reportError(error, thread: id) }
  }

  func post(thread id: UUID, text: String, author: UUID?, wake: [UUID]) {
    do {
      try ensureRunning()
      var op: [String: Any] = [
        "op": "post", "thread": id.uuidString, "text": text, "wake": wake.map(\.uuidString),
      ]
      if let author { op["author"] = author.uuidString }
      write(op)
    } catch { reportError(error, thread: id) }
  }

  func stop(thread id: UUID) {
    guard process?.isRunning == true else { return }
    write(["op": "stop", "thread": id.uuidString])
  }

  func drop(thread id: UUID) {
    threadConfigs.removeValue(forKey: id.uuidString)
    guard process?.isRunning == true else { return }
    write(["op": "drop", "thread": id.uuidString])
  }

  func shutdown() {
    guard process?.isRunning == true else { return }
    write(["op": "shutdown"])
  }

  private func reportError(_ error: Error, thread: UUID?) {
    onEvent?(CoreEvent(
      kind: .error, thread: thread, run: nil, bot: nil, text: nil, error: error.localizedDescription,
      toolName: nil, toolMs: nil, toolIsError: false, message: error.localizedDescription))
  }
}
