import SwiftUI

struct AppShell: View {
    @ObservedObject private var conversationStore = ConversationStore.shared
    @ObservedObject private var bots = BotLibrary.shared
    @State private var showSettings = false
    @State private var showNewChatSheet = false
    @State private var columnVisibility: NavigationSplitViewVisibility = .all

    var body: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            ConversationSidebarView(showNewChatSheet: $showNewChatSheet, showSettings: $showSettings)
                .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 300)
        } detail: {
            detailContent
        }
        .sheet(isPresented: $showNewChatSheet) {
            NewChatSheet()
        }
        .frame(minWidth: 800, minHeight: 500)
        .onAppear {
            conversationStore.load()
            selectMostRecentIfNeeded()
        }
        .onReceive(NotificationCenter.default.publisher(for: .maestroSettings)) { _ in
            showSettings = true
        }
        .onChange(of: conversationStore.selectedConversationID) { _, newValue in
            if newValue != nil { showSettings = false }
            if newValue == nil { selectMostRecentIfNeeded() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .maestroNewChat)) { _ in
            showSettings = false
            showNewChatSheet = true
        }
    }

    /// With nothing selected, the most recently active chat is the default screen.
    private func selectMostRecentIfNeeded() {
        guard conversationStore.selectedConversationID == nil else { return }
        if let latest = conversationStore.conversations.max(by: { $0.updatedAt < $1.updatedAt }) {
            conversationStore.selectConversation(latest.id)
        }
    }

    @ViewBuilder
    private var detailContent: some View {
        if showSettings {
            VStack(spacing: 0) {
                HStack {
                    Button("Back") { showSettings = false }
                    Text("Settings").font(.headline)
                    Spacer()
                }.padding()
                SettingsView()
            }
        } else if let selectedID = conversationStore.selectedConversationID,
           conversationStore.conversation(id: selectedID) != nil {
            ChatView(conversationID: selectedID)
        } else if let empty = bots.emptyMessage {
            ContentUnavailableView(empty, systemImage: "person.crop.circle.badge.questionmark")
        } else {
            ContentUnavailableView("Pick a bot on the left", systemImage: "bubble.left.and.bubble.right")
        }
    }
}

#Preview {
    AppShell()
}
