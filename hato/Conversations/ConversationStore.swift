//
//  ConversationStore.swift
//  hato
//
//  Created by Udit Agarwal on 01/07/26.
//

import Combine
import Foundation

@MainActor
final class ConversationStore: ObservableObject {
  static let shared = ConversationStore()

  @Published private(set) var conversations: [Conversation] = []
  @Published var selectedConversationID: UUID?

  private var saveTask: Task<Void, Never>?
  private let saveDebounceNanoseconds: UInt64 = 500_000_000

  private var storageDirectory: URL {
    let appSupport = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask
    ).first
    let base =
      appSupport?.appendingPathComponent("Hato", isDirectory: true)
      ?? FileManager.default.temporaryDirectory.appendingPathComponent("Hato", isDirectory: true)
    try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    return base
  }

  private var storageURL: URL {
    storageDirectory.appendingPathComponent("conversations.json")
  }

  // Snapshot mode (`--snapshot`): fixtures in memory, never read or write the disk.
  static var inMemory = false

  private init() {}

  /// Snapshot mode only: replace the whole contents and the selection.
  func replaceContents(_ newConversations: [Conversation], selectedID: UUID?) {
    conversations = newConversations
    selectedConversationID = selectedID
  }

  func load() {
    guard !Self.inMemory else { return }
    guard FileManager.default.fileExists(atPath: storageURL.path) else { return }
    do {
      let data = try migrateBots(in: Data(contentsOf: storageURL))
      let decoder = JSONDecoder()
      decoder.dateDecodingStrategy = .iso8601
      let decoded = try decoder.decode([Conversation].self, from: data)
      conversations = decoded.sorted { $0.updatedAt > $1.updatedAt }
      if data != (try Data(contentsOf: storageURL)) { persistNow() }
    } catch {
      print("ConversationStore: failed to load conversations: \(error.localizedDescription)")
    }
  }

  private func migrateBots(in data: Data) throws -> Data {
    guard var records = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
      throw PiError.message("The saved conversation file is not a list of chats.")
    }
    for index in records.indices {
      if records[index]["botID"] == nil {
        if records[index]["agentID"] != nil {
          // Earlier shapes already stored the bot reference; only the key is old.
          records[index]["botID"] = records[index]["agentID"]
        } else {
          // Chats older than the bot store carried their bot inline. Bots are
          // workspace files now, so the chat points at the file bot of that name;
          // when there is none the chat opens read-only.
          let saved = (records[index]["agent"] ?? records[index]["customAgent"]) as? [String: Any]
          let oldType = records[index]["agentType"] as? String ?? "default"
          let name = saved?["name"] as? String ?? (oldType == "default" ? "General" : oldType)
          records[index]["botID"] = BotLibrary.idFor(name: name.lowercased()).uuidString
        }
      }
      if records[index]["allowsMCP"] == nil {
        records[index]["allowsMCP"] = records[index]["source"] as? String != "imessage"
      }
      for key in ["agent", "customAgent", "agentType", "source", "agentID"] {
        records[index].removeValue(forKey: key)
      }
    }
    return try JSONSerialization.data(withJSONObject: records)
  }

  func selectBot(_ botID: UUID, for conversationID: UUID) {
    guard !PiSessions.shared.isRunning(conversationID: conversationID),
      BotLibrary.shared.bot(id: botID) != nil,
      let index = conversations.firstIndex(where: { $0.id == conversationID }),
      conversations[index].botID != botID
    else { return }
    PiSessions.shared.stopConversation(conversationID)
    conversations[index].botID = botID
    conversations[index].updatedAt = Date()
    scheduleSave()
  }

  /// Changes who is in a group chat: two to six bots, in display order. The first bot leads.
  /// A one-bot chat keeps its old session path, so this only edits existing groups.
  func setMembers(_ botIDs: [UUID], for conversationID: UUID) {
    guard !PiSessions.shared.isRunning(conversationID: conversationID),
      let index = conversations.firstIndex(where: { $0.id == conversationID }),
      conversations[index].isGroup,
      (2...6).contains(botIDs.count), Set(botIDs).count == botIDs.count,
      botIDs.allSatisfy({ BotLibrary.shared.bot(id: $0) != nil })
    else { return }
    PiSessions.shared.stopConversation(conversationID)
    conversations[index].botID = botIDs[0]
    conversations[index].extraBotIDs = Array(botIDs.dropFirst())
    conversations[index].updatedAt = Date()
    scheduleSave()
  }

  func scheduleSave() {
    saveTask?.cancel()
    saveTask = Task { [weak self] in
      guard let self else { return }
      try? await Task.sleep(nanoseconds: saveDebounceNanoseconds)
      guard !Task.isCancelled else { return }
      self.persistNow()
    }
  }

  func persistNow() {
    if Self.inMemory { return }
    do {
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
      encoder.dateEncodingStrategy = .iso8601
      let data = try encoder.encode(conversations)
      try data.write(to: storageURL, options: .atomic)
    } catch {
      print("ConversationStore: failed to save conversations: \(error.localizedDescription)")
    }
  }

  func conversation(id: UUID) -> Conversation? {
    conversations.first { $0.id == id }
  }

  func conversationID(forThread thread: String) -> UUID? {
    conversations.first { $0.threadID == thread }?.id
  }

  /// A thread the core created (a bot's task, a routine run, a message from the
  /// `hato` command) becomes a chat of its own; members map back to workspace bots.
  @discardableResult
  func createCoreThread(
    thread: String, title: String, kind: String, members: [UUID], mode: AccessMode
  ) -> Conversation? {
    let known = members.filter { BotLibrary.shared.bot(id: $0) != nil }
    guard let lead = known.first else { return nil }
    let conversation = Conversation(
      title: title.isEmpty ? "Chat" : title, botID: lead, extraBotIDs: Array(known.dropFirst()),
      workingDirectory: BotLibrary.workspace.path, mode: mode, coreThreadID: thread,
      threadKind: kind)
    conversations.insert(conversation, at: 0)
    scheduleSave()
    return conversation
  }

  func updateCoreThread(thread: String, title: String, members: [UUID], mode: AccessMode) {
    guard let index = conversations.firstIndex(where: {
      $0.threadID == thread && $0.threadKind != nil
    }) else { return }
    let known = members.filter { BotLibrary.shared.bot(id: $0) != nil }
    if let lead = known.first, conversations[index].memberIDs != known {
      conversations[index].botID = lead
      conversations[index].extraBotIDs = Array(known.dropFirst())
    }
    if !title.isEmpty { conversations[index].title = title }
    conversations[index].mode = mode
    conversations[index].updatedAt = Date()
    scheduleSave()
  }

  func setMode(_ mode: AccessMode, for conversationID: UUID) {
    guard let index = conversations.firstIndex(where: { $0.id == conversationID }),
      conversations[index].mode != mode
    else { return }
    conversations[index].mode = mode
    scheduleSave()
    if PiSessions.shared.useCore {
      CoreClient.shared.setMode(thread: conversations[index].threadID, mode: mode)
    }
  }

  @discardableResult
  func createConversation(bot: BotDefinition, extraBotIDs: [UUID] = []) -> Conversation {
    // New chats work in the workspace folder.
    let conversation = Conversation(
      title: "New Chat", botID: bot.id, extraBotIDs: extraBotIDs,
      workingDirectory: BotLibrary.workspace.path)
    conversations.insert(conversation, at: 0)
    selectedConversationID = conversation.id
    scheduleSave()
    return conversation
  }

  func updateMessage(
    conversationID: UUID, messageID: UUID, content: String,
    status: MessageStatus = .streaming, failure: String? = nil
  ) {
    guard let index = conversations.firstIndex(where: { $0.id == conversationID }),
      let messageIndex = conversations[index].messages.firstIndex(where: { $0.id == messageID })
    else { return }
    var updated = conversations
    updated[index].messages[messageIndex].content = content
    updated[index].messages[messageIndex].status = status
    updated[index].messages[messageIndex].failure = failure
    updated[index].updatedAt = Date()
    conversations = updated
    scheduleSave()
  }

  func selectConversation(_ id: UUID?) {
    selectedConversationID = id
  }

  func appendMessage(to conversationID: UUID, message: StoredMessage) {
    guard let index = conversations.firstIndex(where: { $0.id == conversationID }) else { return }
    conversations[index].messages.append(message)
    conversations[index].updatedAt = Date()
    if conversations[index].title == "New Chat", message.role == .user {
      conversations[index].title = Self.titleFromFirstMessage(message.content)
    }
    reorderConversation(at: index)
    scheduleSave()
  }

  func deleteConversation(_ id: UUID) {
    PiSessions.shared.stopConversation(id)
    // The core keeps per-thread state, sessions and its store row; deletion forgets all.
    if PiSessions.shared.useCore, let thread = conversation(id: id)?.threadID {
      CoreClient.shared.drop(thread: thread)
    }
    conversations.removeAll { $0.id == id }
    if selectedConversationID == id {
      selectedConversationID = nil
    }
    persistNow()
  }

  private func reorderConversation(at index: Int) {
    let conversation = conversations.remove(at: index)
    conversations.insert(conversation, at: 0)
  }

  private static func titleFromFirstMessage(_ text: String) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count <= 40 {
      return trimmed.isEmpty ? "New Chat" : trimmed
    }
    let prefix = trimmed.prefix(40)
    return "\(prefix)…"
  }
}
