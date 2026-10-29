import Foundation
import SwiftUI

@MainActor
final class AppModel: ObservableObject {
    @Published var isSyncing = false
    @Published var status: String = ""
    @Published var lastResult: SyncResult?
    @Published var lastSync: Date? = UserDefaults.standard.object(forKey: "lastSync") as? Date
    @Published var serverURL: String = Config.serverURL { didSet { Config.serverURL = serverURL } }
    @Published var token: String = Config.token { didSet { Config.token = token } }
    @Published var authorized = SyncEngine.shared.hasRequestedAuthorization

    func appBecameActive() {
        Task {
            if !authorized { return }
            if let last = lastSync, Date().timeIntervalSince(last) < 10 * 60 { return }
            await sync(days: lastSync == nil ? 365 : 7, reason: "app-open")
        }
    }

    func requestAccess() {
        Task {
            do {
                try await SyncEngine.shared.requestAuthorization()
                authorized = true
                BackgroundSync.startObservers()
                await sync(days: lastSync == nil ? 365 : 7, reason: "first")
            } catch {
                status = "Kunde inte få åtkomst: \(error.localizedDescription)"
            }
        }
    }

    func sync(days: Int, reason: String = "manual") async {
        guard !isSyncing else { return }
        isSyncing = true
        status = days > 30 ? "Hämtar \(days) dagar historik…" : "Synkar…"
        defer { isSyncing = false }
        do {
            let result = try await SyncEngine.shared.sync(days: days, reason: reason, force: true)
            lastResult = result
            lastSync = Date()
            status = "Klart: \(result.metrics) värden, \(result.workouts) pass, \(result.nights) nätter."
        } catch {
            status = "Fel: \(error.localizedDescription)"
        }
        lastSync = UserDefaults.standard.object(forKey: "lastSync") as? Date
    }
}

enum Config {
    private static func plist(_ key: String) -> String {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
    }

    static var serverURL: String {
        get {
            let s = UserDefaults.standard.string(forKey: "serverURL") ?? ""
            return s.isEmpty ? plist("HAServerURL") : s
        }
        set { UserDefaults.standard.set(newValue == plist("HAServerURL") ? "" : newValue, forKey: "serverURL") }
    }

    static var token: String {
        get {
            let s = UserDefaults.standard.string(forKey: "ingestToken") ?? ""
            return s.isEmpty ? plist("HAIngestToken") : s
        }
        set { UserDefaults.standard.set(newValue == plist("HAIngestToken") ? "" : newValue, forKey: "ingestToken") }
    }
}
