import AppKit
import SwiftUI

/// `--snapshot <dir>`: renders the real views with fixture data into off-screen
/// PNGs and exits. Nothing is ordered front, the app never activates, the real
/// conversations file is never touched, and the core never starts.
@MainActor
enum Snapshot {
  static let enabled = CommandLine.arguments.count >= 3 && CommandLine.arguments[1] == "--snapshot"

  static func run() -> Never {
    let directory = CommandLine.arguments[2]
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    ConversationStore.inMemory = true
    try? FileManager.default.createDirectory(
      atPath: directory, withIntermediateDirectories: true)

    let bots = BotLibrary.shared.bots
    let store = ConversationStore.shared
    let runner = PiSessions.shared
    let luffy = bots.first { $0.name.lowercased() == "luffy" } ?? bots.first
    let nami = bots.first { $0.name.lowercased() == "nami" } ?? bots.dropFirst().first
    let jinbei = bots.first { $0.name.lowercased() == "jinbei" } ?? bots.dropFirst(2).first
    let now = Date()

    var fixtures: [Conversation] = []
    if let luffy {
      fixtures.append(Conversation(
        title: "Luffy", botID: luffy.id,
        messages: [
          StoredMessage(role: .user, content: "Say hello in one line."),
          StoredMessage(
            role: .assistant, content: "Hello Udit. **One line**, as ordered — what needs routing today?",
            botID: luffy.id),
        ], updatedAt: now))
    }
    if let luffy, let nami {
      fixtures.append(Conversation(
        title: "Luffy, Nami", botID: luffy.id, extraBotIDs: [nami.id],
        messages: [
          StoredMessage(role: .user, content: "@Luffy who owns job applications?"),
          StoredMessage(
            role: .user, content: "@Nami say in one line what you track.", botID: luffy.id),
          StoredMessage(
            role: .assistant, content: "I track job applications: where Udit applied, what stage each is in, and what needs a follow-up.",
            botID: nami.id),
        ], updatedAt: now.addingTimeInterval(-600)))
    }
    var workingID: UUID?
    if let jinbei {
      let working = Conversation(
        title: "Jinbei", botID: jinbei.id,
        messages: [
          StoredMessage(role: .user, content: "Draft the plan for next week."),
          StoredMessage(role: .assistant, content: "", botID: jinbei.id, status: .streaming),
        ], updatedAt: now.addingTimeInterval(-300))
      workingID = working.id
      fixtures.append(working)
    }
    if let nami {
      fixtures.append(Conversation(
        title: "Nami", botID: nami.id,
        messages: [
          StoredMessage(role: .user, content: "List this week's applications."),
          StoredMessage(
            role: .assistant, content: "", botID: nami.id, status: .failed,
            failure: "The core process exited; it restarts on the next message."),
        ], updatedAt: now.addingTimeInterval(-1200)))
    }
    // A routine thread the core created, with the mode its file set.
    var routineThread: Conversation?
    if let mail = bots.first(where: { $0.name.lowercased() == "mail" }) ?? luffy {
      let thread = Conversation(
        title: "morning-sweep", botID: mail.id,
        messages: [
          StoredMessage(
            role: .user,
            content: "Sweep unread mail from the last 24 hours and end with a 5-line brief."),
          StoredMessage(
            role: .assistant,
            content: "Swept 23 messages. 14 newsletters archived, 3 drafts wait for you, 2 need you, and today has one clash at 15:00.",
            botID: mail.id),
        ], updatedAt: now.addingTimeInterval(-1800), mode: .auto,
        coreThreadID: "thr_01K5MORNING", threadKind: "routine")
      routineThread = thread
      fixtures.append(thread)
    }
    store.replaceContents(fixtures, selectedID: fixtures.first?.id)
    if let workingID { runner.snapshotRunning.insert(workingID) }
    runner.replaceRoutines([
      CoreRoutine(
        id: "morning-sweep", description: "Inbox sweep and brief before work.", enabled: true),
      CoreRoutine(
        id: "weekly-review", description: "Review the week's receipts and flags.", enabled: false),
    ])

    for dark in [true, false] {
      let tag = dark ? "dark" : "light"
      store.replaceContents(fixtures, selectedID: fixtures.first?.id)
      render(AppShell(), name: "01-roster-direct-\(tag)", dark: dark, in: directory)
      if let group = fixtures.first(where: { $0.isGroup }) {
        store.replaceContents(fixtures, selectedID: group.id)
        render(AppShell(), name: "02-group-chat-\(tag)", dark: dark, in: directory)
      }
      if let workingID {
        store.replaceContents(fixtures, selectedID: workingID)
        render(AppShell(), name: "03-working-\(tag)", dark: dark, in: directory)
      }
      render(NewChatSheet(), name: "04-new-group-\(tag)", dark: dark, in: directory)
      render(
        ComposerView(
          placeholder: "Message Luffy", isRunning: false, isDisabled: false,
          text: .constant("Draft the plan for the offsite"), onStop: {}, onSend: {})
        .padding()
        .frame(width: 1100),
        name: "07-composer-typed-\(tag)", dark: dark, in: directory)
      render(
        ComposerView(
          placeholder: "Message Mail", isRunning: false, isDisabled: false,
          text: .constant("Run the morning sweep"), mode: .supervised, onModeChange: { _ in },
          onStop: {}, onSend: {})
        .padding()
        .frame(width: 1100),
        name: "08-mode-picker-\(tag)", dark: dark, in: directory)
      render(
        ApprovalCard(
          approval: PiSessions.Approval(
            id: "ask_7", conversationID: UUID(), title: "gmail_send",
            message: """
              {
                "body" : "Tuesday 18 Nov at 3 pm works for me.",
                "subject" : "Re: Interview slot next week",
                "to" : "priya@acme.com"
              }
              """, isCore: true)
        ) { _, _ in }
        .padding()
        .frame(maxWidth: 720, alignment: .leading),
        name: "09-ask-card-\(tag)", dark: dark, in: directory)
      if let routineThread {
        store.replaceContents(fixtures, selectedID: routineThread.id)
        render(AppShell(), name: "10-routine-thread-\(tag)", dark: dark, in: directory)
      }
      render(SettingsView(), name: "05-settings-\(tag)", dark: dark, in: directory)
      render(
        ContentUnavailableView(
          "No bots in ~/Hato/.agents/bots",
          systemImage: "person.crop.circle.badge.questionmark"),
        name: "06-empty-workspace-\(tag)", dark: dark, in: directory)
    }
    print("snapshot: wrote PNGs to \(directory)")
    exit(0)
  }

  // One off-screen window for everything: never ordered, never shown, but SwiftUI
  // only finishes layout and text rendering for a view that sits in a window.
  private static var renderWindow: NSWindow?

  private static func render<V: View>(_ view: V, name: String, dark: Bool, in directory: String) {
    // Off-screen there is no real window behind the root view, so paint the
    // window backdrop explicitly or translucent fills composite against nothing.
    let scheme: ColorScheme = dark ? .dark : .light
    NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    let hosting = NSHostingView(rootView: view
      .frame(width: 1100, height: 720)
      .preferredColorScheme(scheme)
      .environment(\.colorScheme, scheme)
      .background(Color(nsColor: .windowBackgroundColor)))
    hosting.frame = NSRect(x: 0, y: 0, width: 1100, height: 720)
    hosting.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    if renderWindow == nil {
      renderWindow = NSWindow(
        contentRect: NSRect(x: -20_000, y: -20_000, width: 1100, height: 720),
        styleMask: [.borderless], backing: .buffered, defer: true)
    }
    renderWindow?.contentView = hosting
    renderWindow?.appearance = hosting.appearance
    hosting.layoutSubtreeIfNeeded()
    // Let SwiftUI finish its async layout passes before drawing.
    RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    hosting.layoutSubtreeIfNeeded()
    guard let rep = hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds) else {
      print("snapshot: \(name): no bitmap rep")
      return
    }
    hosting.cacheDisplay(in: hosting.bounds, to: rep)
    guard let png = rep.representation(using: .png, properties: [:]) else {
      print("snapshot: \(name): no png data")
      return
    }
    try? png.write(to: URL(fileURLWithPath: "\(directory)/\(name).png"))
  }
}
