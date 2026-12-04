import SwiftUI

struct ChatView: View {
  let conversationID: UUID
  @ObservedObject private var store = ConversationStore.shared
  @ObservedObject private var runner = PiSessions.shared
  @ObservedObject private var bots = BotLibrary.shared
  @State private var prompt = ""
  @FocusState private var composerFocused: Bool

  private func name(of id: UUID) -> String { bots.bot(id: id)?.name ?? "Unknown" }

  var body: some View {
    if let conversation = store.conversation(id: conversationID) {
      let lead = bots.bot(id: conversation.botID)
      let title = conversation.isCoreThread
        ? conversation.title
        : conversation.isGroup
          ? conversation.memberIDs.map { name(of: $0) }.joined(separator: ", ")
          : (lead?.name ?? "Unavailable bot")
      let subtitle = conversation.isGroup
        ? "\(conversation.memberIDs.count) bots"
        : (lead?.description ?? "")
      VStack(spacing: 0) {
        // Header: avatar, name, one-line description; Stop and the menu on the right.
        HStack(spacing: 10) {
          if conversation.isGroup {
            GroupAvatar(memberIDs: conversation.memberIDs, size: 28,
                        isWorking: runner.isRunning(conversationID: conversationID))
          } else {
            BotAvatar(botID: conversation.botID, size: 28,
                      isWorking: runner.isRunning(conversationID: conversationID))
          }
          VStack(alignment: .leading, spacing: 1) {
            Text(title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
            if !subtitle.isEmpty && !conversation.isGroup {
              Text(subtitle).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
            } else if conversation.isGroup {
              Text(subtitle).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
            }
          }
          Spacer()
          if runner.isRunning(conversationID: conversationID) {
            Button("Stop") { runner.stopConversation(conversationID) }
              .font(.system(size: 12, weight: .medium))
              .padding(.horizontal, 10)
              .padding(.vertical, 4)
              .background(Color.primary.opacity(0.08), in: Capsule())
              .buttonStyle(.plain)
          }
          Menu {
            if conversation.isGroup {
              ForEach(bots.bots) { bot in
                Toggle(
                  bot.name,
                  isOn: Binding(
                    get: { conversation.memberIDs.contains(bot.id) },
                    set: { on in
                      var members = conversation.memberIDs
                      if on { members.append(bot.id) } else { members.removeAll { $0 == bot.id } }
                      store.setMembers(members, for: conversationID)
                    })
                )
                .disabled(
                  conversation.memberIDs.contains(bot.id)
                    ? conversation.memberIDs.count <= 2 : conversation.memberIDs.count >= 6)
              }
              Divider()
            }
            Button("Clear Chat", role: .destructive) { store.deleteConversation(conversationID) }
          } label: {
            Image(systemName: "ellipsis")
              .font(.system(size: 13))
              .frame(width: 28, height: 28)
              .contentShape(Rectangle())
          }
          .menuStyle(.borderlessButton)
          .menuIndicator(.hidden)
          .frame(width: 28)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        Divider()
        ForEach(runner.approvals(for: conversationID)) { approval in
          ApprovalCard(approval: approval) { decision, note in
            runner.respond(approval, decision: decision, note: note)
          }
        }
        ScrollViewReader { proxy in
          ScrollView {
            HStack(spacing: 0) {
              Spacer(minLength: 0)
              LazyVStack(spacing: 16) {
                ForEach(conversation.messages) { message in
                  MessageBubble(
                    message: message,
                    isGroup: conversation.isGroup
                      || (message.role == .assistant && message.botID != conversation.botID)
                  )
                  .id(message.id)
                }
              }
              .frame(maxWidth: 720)
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
          }
          .onChange(of: conversation.messages.last?.content) { _, _ in
            if let id = conversation.messages.last?.id { proxy.scrollTo(id, anchor: .bottom) }
          }
          .onAppear {
            if let id = conversation.messages.last?.id { proxy.scrollTo(id, anchor: .bottom) }
          }
        }
        if lead == nil {
          // The messages stay readable; the composer below is disabled.
          Text("This bot's file is gone").foregroundStyle(.secondary).padding(.top, 8)
        }
        ComposerView(
          placeholder: conversation.isGroup
            ? "Message the group, @Name picks a bot" : "Message \(lead?.name ?? "bot")",
          isRunning: runner.isRunning(conversationID: conversationID),
          isDisabled: lead == nil, text: $prompt, isFocused: $composerFocused,
          mode: conversation.mode,
          onModeChange: { store.setMode($0, for: conversationID) },
          onStop: { runner.stopConversation(conversationID) }
        ) {
          let message = prompt
          prompt = ""
          Task { await runner.sendMessage(conversationID: conversationID, text: message) }
        }
      }
      .onAppear { composerFocused = true }
      .onChange(of: conversationID) { _, _ in composerFocused = true }
    } else {
      ContentUnavailableView("Conversation not found", systemImage: "bubble.left.and.bubble.right")
    }
  }
}
