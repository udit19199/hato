import SwiftUI

/// A bot waits for the user's answer before a tool call: the old per-chat pi
/// approval, and the core's ask with Allow, Allow for this chat and Deny.
struct ApprovalCard: View {
  let approval: PiSessions.Approval
  let onRespond: (CoreAnswer, String?) -> Void
  @State private var note = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(approval.title).font(.headline)
      ScrollView {
        Text(approval.message)
          .font(.caption)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
      }.frame(maxHeight: 150)
      if approval.isCore {
        TextField("Note to the bot (optional)", text: $note)
          .textFieldStyle(.roundedBorder)
          .font(.caption)
        HStack {
          Button("Allow") { onRespond(.allow, nil) }
          Button("Allow for this chat") { onRespond(.allowChat, nil) }
          Button("Deny") { onRespond(.deny, note.isEmpty ? nil : note) }
        }
      } else {
        HStack {
          Button("Approve") { onRespond(.allow, nil) }
          Button("Deny") { onRespond(.deny, nil) }
        }
      }
    }.padding()
  }
}
