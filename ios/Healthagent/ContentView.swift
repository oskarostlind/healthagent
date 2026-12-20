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
    @State private var assistant: Assistant = .claude

    private func promptRow(_ prompt: String) -> some View {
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

    /// Täckande navigationsfält bara på de scrollade skärmdumparna.
    static let solidBar = Demo.screen == "chatgpt" || Demo.screen == "prompts"

    static let prompts = [
        "Hur har min sömn varit den här veckan jämfört med förra?",
        "Visa min löpvolym per vecka de senaste tre månaderna.",
        "Hur har vilopuls och HRV utvecklats sedan i somras?",
        "Sammanfatta gårdagen: steg, aktivitet, träning och sömn.",
    ]

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            List {
                if !model.setupComplete {
                    Section {
                        Check(done: true, text: "Inloggad med Apple")
                        Check(done: model.healthRequested, text: "Åtkomst till Hälsa")
                        Check(done: (model.account?.days ?? 0) > 0, text: "Historik synkad")
                        Check(done: (model.account?.connections ?? 0) > 0, text: "Kopplad till Claude eller ChatGPT")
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
                            Text("Välj \"Slå på alla\" för bäst svar. Du kan ändra detta senare i Inställningar → Hälsa.")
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
                        LabeledContent("Kopplad till AI", value: a.connections > 0 ? "Ja" : "Inte än")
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
                    NavigationLink {
                        WorkoutsView()
                    } label: {
                        Label("Träningspass", systemImage: "figure.run")
                    }
                } footer: {
                    Text("Slå ihop pass som delats upp, t.ex. när löpbandet stängts av mitt i ett långpass.")
                }

                Section {
                    Picker("AI", selection: $assistant) {
                        Text("Claude").tag(Assistant.claude)
                        Text("ChatGPT").tag(Assistant.chatgpt)
                    }
                    .pickerStyle(.segmented)
                    .id("connect")
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(assistant.steps.enumerated()), id: \.offset) { i, text in
                            Step(n: i + 1, text: text)
                        }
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
                    Link(destination: assistant.guideURL) {
                        Label("Steg för steg i guiden", systemImage: "book")
                    }
                } header: {
                    Text("Koppla till din AI")
                } footer: {
                    Text(assistant.footer)
                }

                Section {
                    ForEach(Self.prompts, id: \.self) { prompt in
                        promptRow(prompt)
                            .id(prompt == Self.prompts.first ? "prompts" : prompt)
                    }
                } header: {
                    Text("Exempelfrågor")
                } footer: {
                    Text("Tryck för att kopiera. Claude: slå på Healthagent under + → Connectors. ChatGPT: välj Healthagent i chatten.")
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
            .onAppear {
                switch Demo.screen {
                case "chatgpt":
                    assistant = .chatgpt
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { proxy.scrollTo("connect", anchor: UnitPoint(x: 0.5, y: 0.2)) }
                case "prompts":
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { proxy.scrollTo("prompts", anchor: UnitPoint(x: 0.5, y: 0.2)) }
                default:
                    break
                }
            }
            }
            .navigationTitle("Healthagent")
            .toolbarBackground(Self.solidBar ? .visible : .automatic, for: .navigationBar)
            .toolbarBackground(Self.solidBar ? AnyShapeStyle(Color.black) : AnyShapeStyle(.bar), for: .navigationBar)
            .toolbarColorScheme(Self.solidBar ? .dark : nil, for: .navigationBar)
            .refreshable { await model.sync(days: 7) }
            .confirmationDialog("Radera konto och all data?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Radera allt", role: .destructive) { model.deleteAccount() }
                Button("Avbryt", role: .cancel) {}
            } message: {
                Text("All hälsodata på servern och alla kopplingar till Claude och ChatGPT tas bort direkt. Datan i Apple Hälsa påverkas inte.")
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

enum Assistant: Hashable {
    case claude, chatgpt

    var steps: [String] {
        switch self {
        case .claude:
            return [
                "Öppna Claude på webben (claude.ai) eller i datorappen.",
                "Customize → Connectors → + Add → Add custom connector.",
                "Namn: Healthagent. URL: adressen nedan. Tryck Add.",
                "Tryck Connect och logga in med samma Apple-ID som här.",
            ]
        case .chatgpt:
            return [
                "Öppna chatgpt.com i webbläsaren (Plus, Pro, Business eller Enterprise).",
                "Inställningar → Apps → Advanced settings → slå på Developer mode.",
                "Create app: namn Healthagent, URL: adressen nedan, autentisering OAuth.",
                "Logga in med samma Apple-ID som här. Välj sedan Healthagent i chatten.",
            ]
        }
    }

    var footer: String {
        switch self {
        case .claude:
            return "Claude Free kan ha en egen connector. Kopplingen gäller sedan även i Claude-appen på mobilen."
        case .chatgpt:
            return "ChatGPT kräver Developer mode, som bara finns på webben och inte på gratisplanen. Menynamnen kan skilja sig lite."
        }
    }

    var guideURL: URL {
        URL(string: Config.serverURL + (self == .claude ? "/kom-igang#claude" : "/kom-igang#chatgpt"))!
    }
}
