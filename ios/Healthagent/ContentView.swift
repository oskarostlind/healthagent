import SwiftUI
import UIKit

struct ContentView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        if model.signedIn {
            MainView()
        } else {
            OnboardingView()
        }
    }
}

struct MainView: View {
    @EnvironmentObject var model: AppModel
    @State private var confirmDelete = false
    @State private var copied = false
    @State private var copiedPrompt: String?

    static let prompts = [
        "Hur har min sömn varit den här veckan jämfört med förra?",
        "Visa min löpvolym per vecka de senaste tre månaderna.",
        "Hur har vilopuls och HRV utvecklats sedan i somras?",
        "Sammanfatta gårdagen: steg, aktivitet, träning och sömn.",
    ]

    var body: some View {
        NavigationStack {
            List {
                if !model.setupComplete {
                    Section {
                        Check(done: true, text: "Inloggad med Apple")
                        Check(done: model.healthRequested, text: "Åtkomst till Hälsa")
                        Check(done: (model.account?.days ?? 0) > 0, text: "Historik synkad")
                        Check(done: (model.account?.connections ?? 0) > 0, text: "Kopplad till Claude")
                        Link(destination: Config.guideURL) {
                            Label("Öppna guiden steg för steg", systemImage: "book")
                        }
                    } header: {
                        Text("Kom igång")
                    }
                }

                if !model.healthRequested {
                    Section {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Ge åtkomst till Hälsa").font(.headline)
                            Text("Välj \"Slå på alla\" för bäst svar i Claude. Du kan ändra detta senare i Inställningar → Hälsa.")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                        Button {
                            model.requestHealthAccess()
                        } label: {
                            Label("Ge åtkomst till Hälsa", systemImage: "heart.text.square")
                        }
                    }
                }

                Section("Status") {
                    LabeledContent("Senast synkad") {
                        if let last = model.lastSync {
                            Text(last, format: .relative(presentation: .named))
                        } else {
                            Text("Aldrig")
                        }
                    }
                    if let a = model.account {
                        LabeledContent("På servern", value: "\(a.days) dagar · \(a.workouts) pass · \(a.nights) nätter")
                        LabeledContent("Kopplad till Claude", value: a.connections > 0 ? "Ja" : "Inte än")
                    }
                    if !model.status.isEmpty {
                        Text(model.status)
                            .font(.footnote)
                            .foregroundStyle(model.status.hasPrefix("Fel") ? .red : .secondary)
                    }
                }

                Section {
                    Button {
                        Task { await model.sync(days: 7) }
                    } label: {
                        HStack {
                            Label("Synka nu", systemImage: "arrow.triangle.2.circlepath")
                            Spacer()
                            if model.isSyncing { ProgressView() }
                        }
                    }
                    .disabled(model.isSyncing || !model.healthRequested)
                    Button {
                        Task { await model.sync(days: 365, reason: "history") }
                    } label: {
                        Label("Synka historik (365 dagar)", systemImage: "clock.arrow.circlepath")
                    }
                    .disabled(model.isSyncing || !model.healthRequested)
                } footer: {
                    Text("Appen synkar automatiskt när du öppnar den och i bakgrunden ungefär en gång i timmen.")
                }

                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Step(n: 1, text: "Öppna Claude på webben (claude.ai) eller i datorappen.")
                        Step(n: 2, text: "Customize → Connectors → + Add → Add custom connector.")
                        Step(n: 3, text: "Namn: Healthagent. URL: adressen nedan. Tryck Add.")
                        Step(n: 4, text: "Tryck Connect och logga in med samma Apple-ID som här.")
                    }
                    .padding(.vertical, 4)
                    Text(model.connectorURL)
                        .font(.footnote.monospaced())
                        .textSelection(.enabled)
                    Button {
                        UIPasteboard.general.string = model.connectorURL
                        copied = true
                    } label: {
                        Label(copied ? "Kopierad" : "Kopiera adress", systemImage: copied ? "checkmark" : "doc.on.doc")
                    }
                    ShareLink(item: model.connectorURL) {
                        Label("Dela adress", systemImage: "square.and.arrow.up")
                    }
                } header: {
                    Text("Koppla till Claude")
                } footer: {
                    Text("Claude får bara läsa din egen data, och bara när du har loggat in i connectorn. Claude Free kan ha en egen connector. Kopplingen gäller sedan även i Claude-appen på mobilen.")
                }

                Section {
                    ForEach(Self.prompts, id: \.self) { prompt in
                        Button {
                            UIPasteboard.general.string = prompt
                            copiedPrompt = prompt
                        } label: {
                            HStack(alignment: .top) {
                                Text(prompt).font(.subheadline).foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: copiedPrompt == prompt ? "checkmark" : "doc.on.doc")
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                } header: {
                    Text("Fråga Claude")
                } footer: {
                    Text("Tryck för att kopiera. Se till att Healthagent är påslaget under + → Connectors i chatten.")
                }

                Section("Konto") {
                    if let email = model.account?.email {
                        LabeledContent("Apple-ID", value: email)
                    }
                    Link(destination: Config.privacyURL) { Label("Integritetspolicy", systemImage: "hand.raised") }
                    Link(destination: Config.guideURL) { Label("Guide", systemImage: "book") }
                    Link(destination: Config.supportURL) { Label("Support", systemImage: "questionmark.circle") }
                    Link(destination: URL(string: "mailto:info@oskarostlind.se")!) { Label("Kontakta oss", systemImage: "envelope") }
                    Button("Logga ut") { model.signOut() }
                    Button("Radera konto och all data", role: .destructive) { confirmDelete = true }
                        .disabled(model.isWorking)
                }
            }
            .navigationTitle("Healthagent")
            .refreshable { await model.sync(days: 7) }
            .confirmationDialog("Radera konto och all data?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Radera allt", role: .destructive) { model.deleteAccount() }
                Button("Avbryt", role: .cancel) {}
            } message: {
                Text("All hälsodata på servern och alla kopplingar till Claude tas bort direkt. Datan i Apple Hälsa påverkas inte.")
            }
        }
    }
}

private struct Step: View {
    let n: Int
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Text("\(n).").font(.subheadline.bold()).foregroundStyle(.pink)
            Text(text).font(.subheadline)
        }
    }
}

private struct Check: View {
    let done: Bool
    let text: String

    var body: some View {
        Label {
            Text(text).foregroundStyle(done ? .secondary : .primary)
        } icon: {
            Image(systemName: done ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(done ? .green : .secondary)
        }
    }
}
