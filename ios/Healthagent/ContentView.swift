import SwiftUI

struct ContentView: View {
    @EnvironmentObject var model: AppModel
    @State private var showSettings = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 10) {
                            Image(systemName: "waveform.path.ecg")
                                .font(.title2)
                                .foregroundStyle(.pink)
                            Text("Brygga till Claude")
                                .font(.headline)
                        }
                        Text("Läser din hälso- och träningsdata och skickar dagssammanfattningar till din privata server, där Claude hämtar dem via MCP.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }

                Section("Status") {
                    LabeledContent("Hälsa-åtkomst", value: model.authorized ? "Begärd" : "Inte begärd")
                    LabeledContent("Senast synkad") {
                        if let last = model.lastSync {
                            Text(last, format: .relative(presentation: .named))
                        } else {
                            Text("Aldrig")
                        }
                    }
                    if !model.status.isEmpty {
                        Text(model.status)
                            .font(.footnote)
                            .foregroundStyle(model.status.hasPrefix("Fel") ? .red : .secondary)
                    }
                }

                Section {
                    if !model.authorized {
                        Button {
                            model.requestAccess()
                        } label: {
                            Label("Ge åtkomst till Hälsa", systemImage: "heart.text.square")
                        }
                    }
                    Button {
                        Task { await model.sync(days: 7) }
                    } label: {
                        HStack {
                            Label("Synka nu (7 dagar)", systemImage: "arrow.triangle.2.circlepath")
                            Spacer()
                            if model.isSyncing { ProgressView() }
                        }
                    }
                    .disabled(model.isSyncing || !model.authorized)

                    Button {
                        Task { await model.sync(days: 365, reason: "history") }
                    } label: {
                        Label("Synka historik (365 dagar)", systemImage: "clock.arrow.circlepath")
                    }
                    .disabled(model.isSyncing || !model.authorized)
                } footer: {
                    Text("Appen synkar också automatiskt när du öppnar den och i bakgrunden ungefär en gång i timmen (iOS bestämmer exakt när).")
                }

                Section {
                    DisclosureGroup("Server", isExpanded: $showSettings) {
                        TextField("Server-URL", text: $model.serverURL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .font(.footnote.monospaced())
                        SecureField("Ingest-token", text: $model.token)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.footnote.monospaced())
                    }
                }
            }
            .navigationTitle("Healthagent")
            .refreshable { await model.sync(days: 7) }
        }
    }
}
