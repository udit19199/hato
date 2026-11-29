import Combine
import Foundation
import CryptoKit

@MainActor
final class BotLibrary: ObservableObject {
  static let shared = BotLibrary()

  /// The workspace folder: UserDefaults `workspace_dir`, `~` allowed, default ~/Maestro.
  static var workspace: URL {
    let saved = UserDefaults.standard.string(forKey: "workspace_dir") ?? ""
    let raw = saved.trimmingCharacters(in: .whitespaces).isEmpty ? "~/Maestro" : saved
    return URL(fileURLWithPath: (raw as NSString).expandingTildeInPath, isDirectory: true)
  }
  static var agentsDirectory: URL {
    workspace.appendingPathComponent(".agents/agents", isDirectory: true)
  }

  /// Every bot gets this folder as a pi skill source: pi lists the skills' names
  /// and descriptions, and a bot loads one when it needs it.
  static var skillsDirectory: URL {
    workspace.appendingPathComponent(".agents/skills", isDirectory: true)
  }

  /// Bots are read-only here: the files are edited outside the app.
  @Published private(set) var bots: [BotDefinition] = []
  // The text of every bot file at the last reload, to tell whether anything changed.
  private var loadedFiles: [String: String] = [:]

  /// What the bot pickers show when the folder has no bot files.
  var emptyMessage: String? {
    bots.isEmpty
      ? "No bots in \((Self.agentsDirectory.path as NSString).abbreviatingWithTildeInPath)" : nil
  }

  private init() { reload() }

  func bot(id: UUID) -> BotDefinition? { bots.first { $0.id == id } }

  /// Deterministic id from the bot's name, so conversations keep stable bot ids
  /// across launches: SHA-256 of "maestro-bot:<name>", first 16 bytes,
  /// version/variant bits set like a v5 UUID.
  static func idFor(name: String) -> UUID {
    var bytes = Array(SHA256.hash(data: Data(("maestro-bot:" + name).utf8)).prefix(16))
    bytes[6] = (bytes[6] & 0x0F) | 0x50
    bytes[8] = (bytes[8] & 0x3F) | 0x80
    return UUID(uuid: (
      bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
      bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
  }

  /// Reads every *.md directly in <workspace>/.agents/agents/. No file watcher:
  /// the app calls this when it becomes active and when the New Chat sheet opens.
  /// `bots` is published only when a file changed, appeared or went away, and
  /// CoreClient resends the list to the core on every publish.
  func reload() {
    let items = (try? FileManager.default.contentsOfDirectory(
      at: Self.agentsDirectory, includingPropertiesForKeys: nil)) ?? []
    var files: [String: String] = [:]
    var loaded: [BotDefinition] = []
    for file in items where file.pathExtension == "md" {
      guard let text = try? String(contentsOf: file, encoding: .utf8) else { continue }
      files[file.path] = text
      guard let parsed = Self.parseFrontmatter(text) else { continue }
      let name = parsed.name
      var bot = BotDefinition(
        id: Self.idFor(name: name),
        name: parsed.displayName ?? name.prefix(1).uppercased() + name.dropFirst(),
        systemPrompt: parsed.body,
        file: file)
      bot.description = parsed.description ?? ""
      loaded.append(bot)
    }
    guard files != loadedFiles else { return }
    loadedFiles = files
    bots = loaded.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
  }

  /// Tiny parser of the leading --- block: top-level scalar `name` and
  /// `description` (possibly quoted), `display_name` under `maestro:`, body after.
  static func parseFrontmatter(_ text: String) -> (name: String, displayName: String?, description: String?, body: String)? {
    guard text.hasPrefix("---") else { return nil }
    let lines = text.components(separatedBy: "\n")
    guard lines.count > 2 else { return nil }
    var name: String?
    var displayName: String?
    var description: String?
    var inMaestro = false
    var end = 0
    for (index, line) in lines.enumerated() where index > 0 {
      if line == "---" { end = index; break }
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      let isTopLevel = !line.hasPrefix(" ") && !line.hasPrefix("\t")
      if isTopLevel { inMaestro = trimmed.hasPrefix("maestro:") }
      let scalar = { (key: String) -> String? in
        guard trimmed.hasPrefix(key + ":") else { return nil }
        var value = trimmed.dropFirst(key.count + 1).trimmingCharacters(in: .whitespaces)
        if value.count >= 2, value.hasPrefix("\""), value.hasSuffix("\"") {
          value = String(value.dropFirst().dropLast())
        }
        return value.isEmpty ? nil : String(value)
      }
      if isTopLevel, let found = scalar("name") { name = found }
      if isTopLevel, let found = scalar("description") { description = found }
      if inMaestro, !isTopLevel, let found = scalar("display_name") { displayName = found }
    }
    guard end > 0, let name, !name.isEmpty else { return nil }
    let body = lines[(end + 1)...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    return (name, displayName, description, body)
  }
}
