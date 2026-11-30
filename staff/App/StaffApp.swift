//
//  StaffApp.swift
//  staff
//
//  Created by Udit Agarwal on 19/06/26.
//

import SwiftUI

@main
struct StaffApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    init() {
        // Handled before any scene or window exists: renders and exits.
        if Snapshot.enabled { Snapshot.run() }
    }

    var body: some Scene {
        WindowGroup {
            AppShell()
        }
        .defaultSize(width: 900, height: 600)
        .commands {
            CommandGroup(replacing: .appSettings) {
                Button("Settings…") { NotificationCenter.default.post(name: .staffSettings, object: nil) }
                    .keyboardShortcut(",", modifiers: .command)
            }
            CommandGroup(replacing: .newItem) {
                Button("New Chat") {
                    NotificationCenter.default.post(name: .staffNewChat, object: nil)
                }
                .keyboardShortcut("n", modifiers: .command)
            }
        }

        MenuBarExtra("Staff", systemImage: "bubble.left.and.bubble.right") {
            MenuBarContent()
        }


    }
}

private struct MenuBarContent: View {
    var body: some View {
        Button("Open Staff") {
            AppDelegate.activateMainWindow()
        }
        Button("New Chat") {
            NotificationCenter.default.post(name: .staffNewChat, object: nil)
        }
        Divider()
        Button("Settings…") {
            AppDelegate.activateMainWindow()
            NotificationCenter.default.post(name: .staffSettings, object: nil)
        }
        .keyboardShortcut(",", modifiers: .command)
        Divider()
        Button("Quit") {
            NSApplication.shared.terminate(nil)
        }
        .keyboardShortcut("q", modifiers: .command)
    }
}

extension Notification.Name {
    static let staffSettings = Notification.Name("staffSettings")
    static let staffNewChat = Notification.Name("staffNewChat")
}
