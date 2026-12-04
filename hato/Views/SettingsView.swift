import SwiftUI

struct SettingsView: View {
  @ObservedObject private var pi = PiSettings.shared
  @ObservedObject private var runner = PiSessions.shared
  @AppStorage("pi_model") private var model = "cliauthproxy/gpt-6.1-sol"
  // The folder whose .agents/bots/*.md files are the bots.
  @AppStorage("workspace_dir") private var workspace = "~/Hato"
  // Where bots keep memory; empty means <workspace>/memory.
  @AppStorage("memory_dir") private var memory = ""
  private enum Page: String {
    case providers = "Providers"
    case mcp = "MCP servers"
    case mail = "Mail and Calendar"
  }
  @State private var page: Page?
  @State private var input = ""
  @State private var address = ""
  @State private var password = ""

  private static var routinesDirectory: String {
    (BotLibrary.workspace.appendingPathComponent(".agents/hato/routines").path as NSString)
      .abbreviatingWithTildeInPath
  }

  var body: some View {
    VStack {
      if let page {
        HStack {
          Button("Settings") {
            pi.cancel()
            self.page = nil
          }
          Text(page.rawValue).font(.headline)
          Spacer()
        }.padding()
      } else {
        Form {
          TextField("Workspace folder", text: $workspace, prompt: Text("~/Hato"))
            .onSubmit { BotLibrary.shared.reload() }
          TextField("Memory folder", text: $memory, prompt: Text("workspace/memory"))
          Button("Providers") { page = .providers }
          Button("MCP servers") { page = .mcp }
          Button("Mail and Calendar") { page = .mail }
          Section("Routines") {
            if runner.routines.isEmpty {
              Text("Routines are Markdown files in \(Self.routinesDirectory)")
                .foregroundStyle(.secondary)
            } else {
              ForEach(runner.routines) { routine in
                HStack {
                  VStack(alignment: .leading, spacing: 2) {
                    Text(routine.id)
                    if !routine.description.isEmpty {
                      Text(routine.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                  }
                  Spacer()
                  Toggle(
                    "Enabled",
                    isOn: Binding(
                      get: { routine.enabled },
                      set: { runner.setRoutine(routine.id, enabled: $0) })
                  )
                  .labelsHidden()
                  .controlSize(.small)
                  Button("Run now") { runner.runRoutine(routine.id) }
                }
              }
            }
          }
        }
        .formStyle(.grouped)
      }
      if let page {
        Form {
          if let request = pi.inputRequest {
            Section(request.title) {
              switch request.kind {
              case .select(let options):
                Picker("Choose", selection: $input) {
                  Text("Choose an option").tag("")
                  ForEach(options, id: \.self) { Text($0).tag($0) }
                }
              case .secret:
                SecureField("API key", text: $input)
              case .text:
                TextField(request.title, text: $input)
              }
              HStack {
                Button("Continue") {
                  pi.submitInput(input)
                  input = ""
                }.disabled(input.isEmpty)
                Button("Cancel") {
                  pi.cancel()
                  input = ""
                }
              }
            }
          }
          if page == .providers {
            Section("Supported providers") {
              ForEach(pi.providers) { provider in
                HStack {
                  Text(provider.name)
                  Spacer()
                  if provider.connected { Text("Configured").foregroundStyle(.secondary) }
                  if provider.apiKey {
                    Button("API key") { pi.connect(provider: provider.id, method: .apiKey) }
                  }
                  if provider.oauth {
                    Button("Sign in") { pi.connect(provider: provider.id, method: .oauth) }
                  }
                  if !provider.apiKey && !provider.oauth && !provider.connected {
                    Text("Requires provider configuration").foregroundStyle(.secondary)
                  }
                }
              }
            }.disabled(pi.busy)
            Section("Model") {
              Picker("Default model", selection: $model) {
                Text("Choose a model").tag("")
                if !pi.models.contains(where: { $0.id == model }) { Text(model).tag(model) }
                ForEach(pi.models) { Text($0.name).tag($0.id) }
              }.onChange(of: model) { _, _ in PiSessions.shared.stopAll() }
              Button("Refresh providers") { pi.refreshProviders() }.disabled(pi.busy)
            }
          } else if page == .mail {
            Section("Gmail") {
              TextField("Gmail address", text: $address)
              SecureField("App password", text: $password)
              Button("Save") {
                pi.saveMail(address: address, password: password)
                password = ""
              }.disabled(address.isEmpty || password.isEmpty)
            }.disabled(pi.busy)
            Section("Calendar") {
              HStack {
                Text("Add your Google account in System Settings > Internet Accounts first.")
                Spacer()
                Button("Allow access") { pi.allowCalendar() }
              }
            }
          } else {
            Section("Supported MCP servers") {
              ForEach(PiSettings.supportedMCPServers) { server in
                HStack {
                  Text(server.name)
                  Spacer()
                  Button("Connect") { pi.connectMCP(server) }
                }
              }
            }.disabled(pi.busy)
          }
          Text(pi.status).font(.caption).textSelection(.enabled)
          if pi.busy {
            Button("Cancel") {
              pi.cancel()
              input = ""
            }
          }
        }.formStyle(.grouped)
      }
    }
    .onDisappear {
      input = ""
      BotLibrary.shared.reload()
    }
    .onChange(of: page) { _, page in
      pi.status = ""
      if page == .providers { pi.refreshProviders() }
      if page == .mail { pi.refreshMail() }
    }
    .onChange(of: pi.inputRequest?.id) { _, _ in input = "" }
  }
}
