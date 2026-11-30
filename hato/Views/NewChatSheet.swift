import SwiftUI

/// Groups only: a chat with one bot is opened from its roster row.
struct NewChatSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject private var conversationStore = ConversationStore.shared
  @ObservedObject private var bots = BotLibrary.shared
  // In pick order; the first bot picked leads the group.
  @State private var picked: [UUID] = []

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("New Group")
        .font(.title2)
        .fontWeight(.semibold)

      Text("Pick two to six bots. The first bot you pick leads the group.")
        .font(.subheadline)
        .foregroundStyle(.secondary)

      if let empty = bots.emptyMessage { Text(empty).foregroundStyle(.secondary) }

      ScrollView {
        VStack(spacing: 0) {
          ForEach(bots.bots) { bot in
            let on = picked.contains(bot.id)
            Button {
              if on { picked.removeAll { $0 == bot.id } } else if picked.count < 6 { picked.append(bot.id) }
            } label: {
              HStack(spacing: 10) {
                BotAvatar(botID: bot.id, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                  Text(bot.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(.primary)
                  if !bot.description.isEmpty {
                    Text(bot.description).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                  }
                }
                Spacer()
                if on {
                  Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Color.accentColor)
                }
              }
              .padding(.vertical, 6)
              .padding(.horizontal, 4)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(picked.count >= 6 && !on)
          }
        }
      }

      HStack {
        Spacer()
        Button("Cancel") {
          dismiss()
        }
        .keyboardShortcut(.cancelAction)

        Button("Create") {
          if let lead = picked.first.flatMap({ bots.bot(id: $0) }) {
            conversationStore.createConversation(bot: lead, extraBotIDs: Array(picked.dropFirst()))
          }
          dismiss()
        }
        .disabled(picked.count < 2)
        .keyboardShortcut(.defaultAction)
        .buttonStyle(.borderedProminent)
      }
    }
    .onAppear {
      bots.reload()
      picked = []
    }
    .padding(24)
    .frame(width: 480, height: 420)
  }
}
