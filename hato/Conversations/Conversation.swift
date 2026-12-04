import Foundation

/// What a bot may do in this chat without asking (docs/architecture/permissions.md §1).
enum AccessMode: String, Codable, Sendable {
  case supervised, auto, full

  var label: String {
    switch self {
    case .supervised: "Supervised"
    case .auto: "Auto"
    case .full: "Full access"
    }
  }
}

struct Conversation: Identifiable, Codable, Equatable, Sendable {
  let id: UUID
  var title: String
  // The lead bot; it answers group messages that mention no one.
  var botID: UUID
  // Other members of a group chat (up to 5). Empty means a one-bot chat.
  var extraBotIDs: [UUID]
  var messages: [StoredMessage]
  var createdAt: Date
  var updatedAt: Date
  var allowsMCP: Bool
  // Working folder pi runs in. Nil means no repo: pi stays in its config dir.
  var workingDirectory: String?
  // Whether the bot asks before it acts; a new chat starts at full access.
  var mode: AccessMode
  // The core's own id for a thread it created (a task, a routine run); nil for
  // chats the app made, whose thread id is the conversation's UUID.
  var coreThreadID: String?
  // The core's kind for a created thread: direct, group, routine or task.
  var threadKind: String?

  var memberIDs: [UUID] { [botID] + extraBotIDs }
  var isGroup: Bool { !extraBotIDs.isEmpty }
  var isCoreThread: Bool { coreThreadID != nil }
  var threadID: String { coreThreadID ?? id.uuidString }

  init(
    id: UUID = UUID(), title: String, botID: UUID, extraBotIDs: [UUID] = [], messages: [StoredMessage] = [],
    createdAt: Date = Date(), updatedAt: Date = Date(), allowsMCP: Bool = true,
    workingDirectory: String? = nil, mode: AccessMode = .full, coreThreadID: String? = nil,
    threadKind: String? = nil
  ) {
    self.id = id
    self.title = title
    self.botID = botID
    self.extraBotIDs = extraBotIDs
    self.messages = messages
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.allowsMCP = allowsMCP
    self.workingDirectory = workingDirectory
    self.mode = mode
    self.coreThreadID = coreThreadID
    self.threadKind = threadKind
  }

  private enum CodingKeys: String, CodingKey {
    case id, title, botID, extraBotIDs, messages, createdAt, updatedAt, allowsMCP, workingDirectory
    case mode, coreThreadID, threadKind
    // Pre-bot chats stored the bot reference under this key.
    case agentID
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    id = try values.decode(UUID.self, forKey: .id)
    title = try values.decode(String.self, forKey: .title)
    if let bot = try values.decodeIfPresent(UUID.self, forKey: .botID) {
      botID = bot
    } else {
      botID = try values.decode(UUID.self, forKey: .agentID)
    }
    extraBotIDs = try values.decodeIfPresent([UUID].self, forKey: .extraBotIDs) ?? []
    messages = try values.decode([StoredMessage].self, forKey: .messages)
    createdAt = try values.decode(Date.self, forKey: .createdAt)
    updatedAt = try values.decode(Date.self, forKey: .updatedAt)
    allowsMCP = try values.decodeIfPresent(Bool.self, forKey: .allowsMCP) ?? true
    workingDirectory = try values.decodeIfPresent(String.self, forKey: .workingDirectory)
    mode = try values.decodeIfPresent(AccessMode.self, forKey: .mode) ?? .full
    coreThreadID = try values.decodeIfPresent(String.self, forKey: .coreThreadID)
    threadKind = try values.decodeIfPresent(String.self, forKey: .threadKind)
  }

  func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    try values.encode(id, forKey: .id)
    try values.encode(title, forKey: .title)
    try values.encode(botID, forKey: .botID)
    if isGroup { try values.encode(extraBotIDs, forKey: .extraBotIDs) }
    try values.encode(messages, forKey: .messages)
    try values.encode(createdAt, forKey: .createdAt)
    try values.encode(updatedAt, forKey: .updatedAt)
    try values.encode(allowsMCP, forKey: .allowsMCP)
    try values.encodeIfPresent(workingDirectory, forKey: .workingDirectory)
    try values.encode(mode, forKey: .mode)
    try values.encodeIfPresent(coreThreadID, forKey: .coreThreadID)
    try values.encodeIfPresent(threadKind, forKey: .threadKind)
  }
}
