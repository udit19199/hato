import SwiftUI

/// The bot's face: a circle in a stable hue with two capsule eyes. Our own
/// simple shape, not any other product's artwork. While `isWorking` the eyes
/// bounce gently; Reduce Motion turns the animation off.
struct BotAvatar: View {
  let botID: UUID?
  var size: CGFloat = 36
  var isWorking: Bool = false

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var bouncing = false

  private var hue: Double {
    guard let botID else { return 0 }
    let uuid = botID.uuid
    return (Double(uuid.0) * 256 + Double(uuid.1)).truncatingRemainder(dividingBy: 360) / 360
  }

  var body: some View {
    ZStack {
      Circle()
        .fill(botID == nil
          ? Color.secondary.opacity(0.3)
          : Color(hue: hue, saturation: 0.45, brightness: 0.85))
      HStack(spacing: size * 0.16) {
        eye
        eye
      }
      .offset(y: bouncing ? -size * 0.05 : size * 0.02)
    }
    .frame(width: size, height: size)
    .onAppear { updateAnimation() }
    .onChange(of: isWorking) { _, _ in updateAnimation() }
  }

  private var eye: some View {
    Capsule()
      .fill(Color.black.opacity(0.55))
      .frame(width: size * 0.09, height: size * 0.22)
  }

  private func updateAnimation() {
    guard isWorking, !reduceMotion, !Snapshot.enabled else {
      bouncing = false
      return
    }
    withAnimation(.easeInOut(duration: 0.3).repeatForever(autoreverses: true)) {
      bouncing = true
    }
  }
}

/// Two members overlapped at 70%, for a group row or header.
struct GroupAvatar: View {
  let memberIDs: [UUID]
  var size: CGFloat = 36
  var isWorking: Bool = false

  var body: some View {
    let small = size * 0.7
    ZStack(alignment: .bottomLeading) {
      BotAvatar(botID: memberIDs.count > 1 ? memberIDs[1] : memberIDs.first, size: small, isWorking: isWorking)
        .offset(x: size - small, y: 0)
      BotAvatar(botID: memberIDs.first, size: small, isWorking: isWorking)
        .offset(x: 0, y: -(size - small))
    }
    .frame(width: size, height: size)
  }
}
