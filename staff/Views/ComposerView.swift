import SwiftUI

struct ComposerView: View {
    let placeholder: String
    let isRunning: Bool
    let isDisabled: Bool
    @Binding var text: String
    var isFocused: FocusState<Bool>.Binding? = nil
    var onStop: () -> Void = {}
    let onSend: () -> Void

    @FocusState private var localFocus: Bool

    private var canSend: Bool {
        !isDisabled && !isRunning && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        HStack {
            HStack(alignment: .bottom, spacing: 10) {
                TextField(placeholder, text: $text, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.body)
                    .lineLimit(1...5)
                    .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                    .accessibilityLabel(placeholder)
                    .focused(isFocused ?? $localFocus)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        if canSend { onSend() }
                        return .handled
                    }
                Button {
                    if isRunning { onStop() } else if canSend { onSend() }
                } label: {
                    Image(systemName: isRunning ? "stop.fill" : "arrow.up")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(Color(nsColor: .windowBackgroundColor))
                        .frame(width: 28, height: 28)
                        .background(
                            Circle().fill(
                                isRunning ? Color.primary
                                : canSend ? Color.primary : Color.primary.opacity(0.25))
                        )
                }
                .buttonStyle(.plain)
                .disabled(!isRunning && !canSend)
                .accessibilityLabel(isRunning ? "Stop" : "Send message")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.5)
            )
        }
        .frame(maxWidth: 720)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity)
        .fixedSize(horizontal: false, vertical: true)
    }
}
