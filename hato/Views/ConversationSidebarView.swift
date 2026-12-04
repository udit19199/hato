import SwiftUI

/// The roster: one row per bot (its direct chat) plus one per group, like a
/// messaging app whose main objects are bots, not chats.
struct ConversationSidebarView: View {
  @Binding var showNewChatSheet: Bool
  @Binding var showSettings: Bool
  @ObservedObject private var conversationStore = ConversationStore.shared
  @ObservedObject private var bots = BotLibrary.shared
  @ObservedObject private var runner = PiSessions.shared
  @State private var search = ""
  @State private var accountHovering = false

  private struct Row: Identifiable {
    let id: UUID // the conversation's id, or the bot's id when there is no chat yet
    let botID: UUID?
    let conversation: Conversation?
    let name: String
    let preview: String
    let time: Date?
    let isGroup: Bool
    let memberIDs: [UUID]
    let working: Bool
  }

  private var rows: [Row] {
    let conversations = conversationStore.conversations
    var result: [Row] = []
    // Groups and core-created threads (tasks, routine runs) are rows of their own.
    for conversation in conversations where conversation.isGroup || conversation.isCoreThread {
      let names = conversation.memberIDs.map { bots.bot(id: $0)?.name ?? "Unknown" }
      result.append(Row(
        id: conversation.id, botID: nil, conversation: conversation,
        name: conversation.isCoreThread ? conversation.title : names.joined(separator: ", "),
        preview: preview(for: conversation), time: conversation.messages.last.map { _ in conversation.updatedAt },
        isGroup: conversation.memberIDs.count > 1, memberIDs: conversation.memberIDs,
        working: runner.isRunning(conversationID: conversation.id)))
    }
    // One row per bot: its most recently updated direct chat, if any.
    for bot in bots.bots {
      let direct = conversations
        .filter { !$0.isGroup && !$0.isCoreThread && $0.botID == bot.id }
        .max { $0.updatedAt < $1.updatedAt }
      result.append(Row(
        id: direct?.id ?? bot.id, botID: bot.id, conversation: direct,
        name: bot.name,
        preview: direct.map { preview(for: $0) } ?? bot.description,
        time: direct?.messages.isEmpty == false ? direct?.updatedAt : nil,
        isGroup: false, memberIDs: [bot.id],
        working: direct.map { runner.isRunning(conversationID: $0.id) } ?? false))
    }
    let query = search.trimmingCharacters(in: .whitespaces).lowercased()
    let filtered = query.isEmpty ? result : result.filter { $0.name.lowercased().contains(query) }
    return filtered.sorted { a, b in
      switch (a.time, b.time) {
      case let (ta?, tb?): return ta > tb
      case (_?, nil): return true
      case (nil, _?): return false
      case (nil, nil): return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
      }
    }
  }

  private func preview(for conversation: Conversation) -> String {
    if runner.isRunning(conversationID: conversation.id) { return "Working…" }
    guard let last = conversation.messages.last(where: { !$0.content.isEmpty }) else { return "" }
    let text = Self.stripMarkdown(last.content)
    if last.role == .user && last.botID == nil { return "You: " + text }
    if conversation.isGroup, let botID = last.botID, let name = bots.bot(id: botID)?.name {
      return "\(name): \(text)"
    }
    return text
  }

  /// Drops the markers markdown leaves in one-line previews.
  static func stripMarkdown(_ text: String) -> String {
    var out = text.replacingOccurrences(of: "\n", with: " ")
    for marker in ["**", "__", "`", "## ", "# "] {
      out = out.replacingOccurrences(of: marker, with: "")
    }
    return out.trimmingCharacters(in: .whitespaces)
  }

  nonisolated private static func timeText(_ date: Date) -> String {
    let calendar = Calendar.current
    if calendar.isDateInToday(date) {
      return date.formatted(date: .omitted, time: .shortened)
    }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    if let weekAgo = calendar.date(byAdding: .day, value: -7, to: Date()), date > weekAgo {
      return date.formatted(.dateTime.weekday(.wide))
    }
    return date.formatted(date: .numeric, time: .omitted)
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        TextField("Search", text: $search)
          .textFieldStyle(.roundedBorder)
          .font(.system(size: 12))
        Button {
          showNewChatSheet = true
        } label: {
          Image(systemName: "plus")
            .font(.system(size: 13, weight: .semibold))
        }
        .buttonStyle(.plain)
        .help("New group")
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 8)

      ScrollView {
          LazyVStack(spacing: 0) {
            ForEach(rows) { row in
              RosterRow(
                row: (name: row.name, preview: row.preview,
                      time: row.time.map(Self.timeText), isGroup: row.isGroup,
                      memberIDs: row.memberIDs, working: row.working),
                selected: row.conversation != nil && conversationStore.selectedConversationID == row.conversation?.id
              )
              .contentShape(Rectangle())
              .onTapGesture { open(row) }
              .contextMenu {
                if let conversation = row.conversation {
                  Button("Clear Chat", role: .destructive) {
                    conversationStore.deleteConversation(conversation.id)
                  }
                }
              }
              .id(row.id)
            }
          }
          .padding(.horizontal, 6)
        }

      Rectangle()
        .fill(Color.primary.opacity(0.08))
        .frame(height: 1)
      Button {
        NotificationCenter.default.post(name: .hatoSettings, object: nil)
      } label: {
        HStack(spacing: 8) {
          Image(systemName: "person.crop.circle")
            .font(.system(size: 16))
          Text(NSFullUserName())
            .font(.system(size: 12))
            .lineLimit(1)
          Spacer(minLength: 0)
        }
        .foregroundStyle(.primary)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .background(
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(Color.primary.opacity(accountHovering ? 0.05 : 0))
        )
      }
      .buttonStyle(.plain)
      .onHover { accountHovering = $0 }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .help("Open Settings")
    }
    .navigationTitle("")
  }

  private func open(_ row: Row) {
    showSettings = false
    if let conversation = row.conversation {
      conversationStore.selectConversation(conversation.id)
    } else if let botID = row.botID, let bot = bots.bot(id: botID) {
      conversationStore.createConversation(bot: bot)
    }
  }
}

private struct RosterRow: View {
  let row: (name: String, preview: String, time: String?, isGroup: Bool, memberIDs: [UUID], working: Bool)
  let selected: Bool
  @State private var hovering = false

  var body: some View {
    HStack(alignment: .center, spacing: 10) {
      if row.isGroup {
        GroupAvatar(memberIDs: row.memberIDs, size: 36, isWorking: row.working)
      } else {
        BotAvatar(botID: row.memberIDs.first, size: 36, isWorking: row.working)
      }
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline) {
          Text(row.name)
            .font(.system(size: 13, weight: .semibold))
            .lineLimit(1)
          Spacer(minLength: 4)
          if let time = row.time {
            Text(time)
              .font(.system(size: 11))
              .foregroundStyle(.secondary)
          }
        }
        Text(row.preview)
          .font(.system(size: 12))
          .foregroundStyle(.secondary)
          .lineLimit(1)
          .truncationMode(.tail)
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 10)
    .frame(height: 56)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .fill(Color.primary.opacity(selected ? 0.10 : hovering ? 0.05 : 0))
    )
    .onHover { hovering = $0 }
  }
}
