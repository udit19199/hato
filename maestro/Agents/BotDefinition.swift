import Foundation

/// One bot as the app shows it. The core reads the same file for everything it
/// runs with (description, model, tools); the app only needs a name and an id.
struct BotDefinition: Identifiable, Equatable, Sendable {
  var id: UUID
  // Display name: `maestro.display_name`, else the capitalised file `name`.
  var name: String
  // One-line description from the bot file's frontmatter.
  var description: String = ""
  var systemPrompt: String
  // Only the old per-chat pi path (PiRPC) reads this; file bots leave it nil.
  var execution: ExecutionChoice?
  // The workspace file this bot is loaded from.
  var file: URL?

  init(
    id: UUID = UUID(), name: String, systemPrompt: String,
    execution: ExecutionChoice? = nil, file: URL? = nil
  ) {
    self.id = id
    self.name = name
    self.systemPrompt = systemPrompt
    self.execution = execution
    self.file = file
  }
}

enum ExecutionChoice: Equatable, Sendable {
  case pi(provider: String?, model: String)
  case claudeCode(model: String)
}
