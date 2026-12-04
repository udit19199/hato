import SwiftUI

/// Udit's lines are right-aligned soft bubbles; the bot's replies are plain
/// markdown text on the left, like a reading surface rather than a chat toy.
struct MessageBubble: View {
  let message: StoredMessage
  var isGroup: Bool = false
  @ObservedObject private var bots = BotLibrary.shared

  private var isOwnUserLine: Bool { message.role == .user && message.botID == nil }

  private var markdownText: Text {
    if let attributed = try? AttributedString(
      markdown: message.content,
      options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    {
      return Text(attributed)
    }
    return Text(message.content)
  }

  var body: some View {
    if message.role == .system {
      HStack {
        Text(message.content)
          .font(.caption)
          .foregroundStyle(.secondary)
          .textSelection(.enabled)
        Spacer(minLength: 0)
      }
    } else if isOwnUserLine {
      HStack {
        Spacer(minLength: 80)
        Text(message.content)
          .font(.body)
          .foregroundStyle(.primary)
          .padding(.horizontal, 14)
          .padding(.vertical, 9)
          .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
          .frame(maxWidth: 520, alignment: .trailing)
          .textSelection(.enabled)
      }
    } else {
      // A user-role line with a botID is a hand-off; it reads as that bot's.
      let botID = message.botID
      let bot = botID.flatMap { bots.bot(id: $0) }
      let streaming = message.status == .streaming && message.content.isEmpty
      HStack {
        VStack(alignment: .leading, spacing: 3) {
          if isGroup || (message.role == .user && botID != nil) {
            HStack(spacing: 6) {
              BotAvatar(botID: botID, size: 20, isWorking: message.status == .streaming)
              Text(bot?.name ?? "Unknown bot")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)
            }
          }
          if streaming {
            HStack(spacing: 6) {
              if !isGroup {
                BotAvatar(botID: botID, size: 20, isWorking: true)
              }
              Text("Working…").font(.body).foregroundStyle(.secondary)
            }
          } else {
            markdownText
              .font(.body)
              .foregroundStyle(.primary)
              .textSelection(.enabled)
          }
          if message.status == .failed {
            Text(message.failure ?? "This request failed.").font(.caption).foregroundStyle(.red)
          } else if message.status == .stopped || message.status == .interrupted {
            Text(
              message.status == .stopped
                ? "Stopped. This reply is incomplete." : "Interrupted. This reply is incomplete."
            )
            .font(.caption).foregroundStyle(.secondary)
          } else if message.status == .completed && message.content.isEmpty {
            Text("No response returned.").font(.caption).foregroundStyle(.secondary)
          }
        }
        .frame(maxWidth: 620, alignment: .leading)
        Spacer(minLength: 40)
      }
    }
  }
}
