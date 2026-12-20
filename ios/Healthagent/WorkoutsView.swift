import SwiftUI

struct WorkoutItem: Decodable, Identifiable, Hashable {
    let id: String
    let activity: String
    let start: Double
    let end: Double
    let durationS: Double
    let distanceM: Double?
    let indoor: Bool?
    let source: String?
    let mergedFrom: [String]?
    let hasStreams: Bool

    var startDate: Date { Date(timeIntervalSince1970: start) }
    var isMerged: Bool { mergedFrom != nil }
}

private struct WorkoutList: Decodable { let workouts: [WorkoutItem] }
private struct MergeBody: Encodable { let ids: [String] }
private struct MergeResult: Decodable { let id: String?; let streams: Bool? }

extension AppModel {
    func fetchWorkouts() async throws -> [WorkoutItem] {
        let r: WorkoutList = try await API.request("GET", "/api/workouts?limit=40")
        return r.workouts
    }

    /// Returnerar false om serierna för någon del saknas än (de läggs till vid nästa synk).
    func mergeWorkouts(_ ids: [String]) async throws -> Bool {
        let r: MergeResult = try await API.request("POST", "/api/workouts/merge", body: MergeBody(ids: ids))
        return r.streams ?? false
    }

    func unmergeWorkout(_ id: String) async throws {
        let q = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
        let _: MergeResult = try await API.request("DELETE", "/api/workouts/merge?id=\(q)")
    }
}

extension APIError {
    /// Serverns felmeddelande ({"error": "..."}) om det finns, annars standardtexten.
    var serverMessage: String {
        if case let .server(_, body) = self,
           let data = body.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let msg = obj["error"] as? String {
            return msg
        }
        return localizedDescription
    }
}

struct WorkoutsView: View {
    @EnvironmentObject var model: AppModel
    @State private var items: [WorkoutItem] = []
    @State private var selection = Set<String>()
    @State private var editMode: EditMode = .inactive
    @State private var loading = true
    @State private var busy = false
    @State private var message: String?
    @State private var isError = false
    @State private var confirmMerge = false

    var body: some View {
        List(selection: $selection) {
            if let message {
                Section {
                    Text(message).font(.footnote).foregroundStyle(isError ? .red : .secondary)
                }
            }
            if loading && items.isEmpty {
                HStack { Spacer(); ProgressView(); Spacer() }
            } else if items.isEmpty {
                Text("Inga pass än").foregroundStyle(.secondary)
            }
            Section {
                ForEach(items) { w in
                    WorkoutRow(w: w)
                        .tag(w.id)
                        .swipeActions {
                            if w.isMerged {
                                Button("Dela upp") { Task { await unmerge(w) } }.tint(.orange)
                            }
                        }
                        .contextMenu {
                            if w.isMerged {
                                Button { Task { await unmerge(w) } } label: { Label("Dela upp", systemImage: "scissors") }
                            }
                        }
                }
            } footer: {
                if !items.isEmpty {
                    Text("Tryck Välj och markera passen som hör ihop, t.ex. när löpbandet stängts av mitt i ett långpass. Passen räknas sedan som ett pass i statistik, träningsbelastning och analyser. Apple Hälsa påverkas inte.")
                }
            }
        }
        .navigationTitle("Träningspass")
        .environment(\.editMode, $editMode)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(editMode.isEditing ? "Klar" : "Välj") {
                    withAnimation {
                        editMode = editMode.isEditing ? .inactive : .active
                        if !editMode.isEditing { selection.removeAll() }
                    }
                }
                .disabled(items.isEmpty)
            }
            ToolbarItem(placement: .bottomBar) {
                if editMode.isEditing {
                    Button {
                        confirmMerge = true
                    } label: {
                        HStack {
                            if busy { ProgressView() }
                            Text(selection.count >= 2 ? "Slå ihop (\(selection.count))" : "Välj minst två pass")
                        }
                    }
                    .disabled(selection.count < 2 || busy)
                }
            }
        }
        .confirmationDialog("Slå ihop passen till ett?", isPresented: $confirmMerge, titleVisibility: .visible) {
            Button("Slå ihop") { Task { await merge() } }
            Button("Avbryt", role: .cancel) {}
        } message: {
            Text("Passen räknas som ett pass i statistik, träningsbelastning och analyser. Datan i Apple Hälsa påverkas inte, och du kan dela upp passet igen.")
        }
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        if Demo.screen != nil { loading = false; return }
        loading = true
        defer { loading = false }
        do {
            items = try await model.fetchWorkouts()
        } catch {
            show(error)
        }
    }

    private func merge() async {
        busy = true
        defer { busy = false }
        do {
            let streams = try await model.mergeWorkouts(Array(selection))
            isError = false
            message = streams
                ? "Passen är ihopslagna."
                : "Passen är ihopslagna. Passdetaljer saknas för ett av passen och läggs till vid nästa synk."
            selection.removeAll()
            editMode = .inactive
            await load()
        } catch {
            show(error)
        }
    }

    private func unmerge(_ w: WorkoutItem) async {
        busy = true
        defer { busy = false }
        do {
            try await model.unmergeWorkout(w.id)
            isError = false
            message = "Passet är uppdelat igen."
            await load()
        } catch {
            show(error)
        }
    }

    private func show(_ error: Error) {
        if case APIError.unauthorized = error {
            model.signOut()
            return
        }
        isError = true
        message = (error as? APIError)?.serverMessage ?? error.localizedDescription
    }
}

private struct WorkoutRow: View {
    let w: WorkoutItem

    private static let names: [String: String] = [
        "running": "Löpning", "walking": "Promenad", "cycling": "Cykling", "hiking": "Vandring",
        "swimming": "Simning", "rowing": "Rodd", "elliptical": "Crosstrainer", "yoga": "Yoga",
        "strength": "Styrketräning", "functional_strength": "Funktionell styrka", "hiit": "HIIT",
        "core": "Core", "cross_training": "Crossträning", "pilates": "Pilates", "stair_climbing": "Trappor",
    ]

    private var name: String {
        let base = Self.names[w.activity] ?? w.activity
        return w.indoor == true && w.activity == "running" ? "\(base) (inomhus)" : base
    }

    private var duration: String {
        let s = Int(w.durationS.rounded())
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name).font(.body)
            HStack(spacing: 6) {
                Text(w.startDate, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated).hour().minute())
                Text("·")
                Text(duration)
                if let d = w.distanceM, d > 0 {
                    Text("·")
                    Text(String(format: "%.2f km", d / 1000))
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            if let parts = w.mergedFrom {
                Label("Ihopslaget · \(parts.count) pass", systemImage: "link")
                    .font(.caption)
                    .foregroundStyle(.tint)
            }
        }
    }
}
