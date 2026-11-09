import Foundation
import SwiftUI
import AuthenticationServices

struct AccountInfo: Decodable {
    let email: String?
    let connectorUrl: String
    let days: Int
    let workouts: Int
    let nights: Int
    let connections: Int
}

@MainActor
final class AppModel: ObservableObject {
    @Published var signedIn = Session.token != nil
    @Published var healthRequested = SyncEngine.shared.hasRequestedAuthorization
    @Published var isSyncing = false
    var isUploadingStreams = false
    @Published var isWorking = false
    @Published var status: String = ""
    @Published var lastSync: Date? = UserDefaults.standard.object(forKey: "lastSync") as? Date
    @Published var account: AccountInfo?

    var connectorURL: String { account?.connectorUrl ?? Config.serverURL + "/api/mcp" }

    init() {
        // Demoläge för App Store-skärmdumpar (startas med -demoScreen <namn> från CI). Påverkar inte vanliga användare.
        guard let screen = Demo.screen, screen != "onboarding" else { return }
        signedIn = true
        healthRequested = true
        lastSync = Date().addingTimeInterval(-4 * 60)
        account = AccountInfo(email: "oskar@privaterelay.appleid.com", connectorUrl: Config.serverURL + "/api/mcp",
                              days: 365, workouts: 212, nights: 340, connections: 2)
        status = "Klart: 9 855 värden, 212 pass, 340 nätter."
    }

    var setupComplete: Bool {
        guard let a = account else { return false }
        return healthRequested && a.days > 0 && a.connections > 0
    }

    func appBecameActive() {
        if Demo.screen != nil { return }
        Task {
            await checkAppleCredential()
            guard signedIn else { return }
            await refreshAccount()
            guard healthRequested else { return }
            await SyncEngine.shared.requestMissingAuthorizationIfNeeded()
            if let last = lastSync, Date().timeIntervalSince(last) < 10 * 60 {
                await uploadStreams()
                return
            }
            await sync(days: lastSync == nil ? 365 : 7, reason: "app-open")
        }
    }

    // MARK: Inloggning

    func handleAppleSignIn(_ result: Result<ASAuthorization, Error>) {
        switch result {
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code == .canceled { return }
            status = "Fel: Apple-inloggningen misslyckades (\(error.localizedDescription))"
        case .success(let auth):
            guard let cred = auth.credential as? ASAuthorizationAppleIDCredential,
                  let data = cred.identityToken,
                  let idToken = String(data: data, encoding: .utf8) else {
                status = "Fel: Apple skickade ingen identitet."
                return
            }
            Task { await signIn(idToken: idToken, appleUserID: cred.user) }
        }
    }

    private func signIn(idToken: String, appleUserID: String) async {
        isWorking = true
        defer { isWorking = false }
        do {
            struct Body: Encodable { let identityToken: String; let consent: Bool }
            struct Reply: Decodable { let token: String }
            let reply: Reply = try await API.request("POST", "/api/auth/apple", body: Body(identityToken: idToken, consent: true), auth: false)
            Session.token = reply.token
            UserDefaults.standard.set(appleUserID, forKey: "appleUserID")
            UserDefaults.standard.set(Date(), forKey: "consentedAt")
            signedIn = true
            status = ""
            // Nytt konto på servern: hämta hela historiken igen.
            UserDefaults.standard.removeObject(forKey: "lastSync")
            lastSync = nil
            await refreshAccount()
            if healthRequested { await sync(days: 365, reason: "first") }
        } catch {
            status = "Fel: \(error.localizedDescription)"
        }
    }

    func signOut() {
        Session.token = nil
        UserDefaults.standard.removeObject(forKey: "lastSync")
        UserDefaults.standard.removeObject(forKey: "appleUserID")
        signedIn = false
        account = nil
        lastSync = nil
        status = ""
    }

    func deleteAccount() {
        Task {
            isWorking = true
            defer { isWorking = false }
            do {
                struct Reply: Decodable { let ok: Bool }
                let _: Reply = try await API.request("DELETE", "/api/account")
                signOut()
                status = "Kontot och all data är raderat."
            } catch {
                status = "Fel: kunde inte radera kontot (\(error.localizedDescription))"
            }
        }
    }

    private func checkAppleCredential() async {
        guard let uid = UserDefaults.standard.string(forKey: "appleUserID") else { return }
        let state = try? await ASAuthorizationAppleIDProvider().credentialState(forUserID: uid)
        if state == .revoked || state == .notFound { signOut() }
    }

    func refreshAccount() async {
        do {
            let info: AccountInfo = try await API.request("GET", "/api/account")
            account = info
        } catch APIError.unauthorized {
            signOut()
        } catch {}
    }

    // MARK: Hälsa och synk

    func requestHealthAccess() {
        Task {
            do {
                try await SyncEngine.shared.requestAuthorization()
                healthRequested = true
                BackgroundSync.startObservers()
                await sync(days: lastSync == nil ? 365 : 7, reason: "first")
            } catch {
                status = "Fel: kunde inte få åtkomst till Hälsa (\(error.localizedDescription))"
            }
        }
    }

    func sync(days: Int, reason: String = "manual") async {
        guard !isSyncing, signedIn else { return }
        isSyncing = true
        status = days > 30 ? "Hämtar \(days) dagar historik…" : "Synkar…"
        defer { isSyncing = false }
        do {
            let result = try await SyncEngine.shared.sync(days: days, reason: reason, force: true)
            lastSync = Date()
            status = "Klart: \(result.metrics) värden, \(result.workouts) pass, \(result.nights) nätter."
            await refreshAccount()
            await uploadStreams()
        } catch SyncError.unauthorized {
            signOut()
            status = "Du har loggats ut. Logga in igen."
        } catch {
            status = "Fel: \(error.localizedDescription)"
        }
        lastSync = UserDefaults.standard.object(forKey: "lastSync") as? Date
    }
}

extension AppModel {
    /// Laddar upp rådata (serier, rutt) för pass som saknas på servern, i omgångar så länge appen är öppen.
    func uploadStreams() async {
        guard signedIn, Demo.screen == nil, !isUploadingStreams else { return }
        isUploadingStreams = true
        defer { isUploadingStreams = false }
        let base = status
        var total = 0
        for _ in 0..<60 {
            let r = await SyncEngine.shared.uploadPendingStreams(max: 5)
            if r.remaining < 0 { // en bakgrundssynk laddar upp just nu
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                continue
            }
            total += r.sent
            if r.sent == 0 || r.remaining == 0 { break }
            status = "Laddar upp passdetaljer… \(total) klara, \(r.remaining) kvar."
        }
        if total > 0 { status = base.isEmpty ? "Passdetaljer uppladdade: \(total) pass." : base + " Passdetaljer: \(total) pass." }
    }
}

enum Demo {
    /// Sätts via startargument (-demoScreen main|chatgpt|prompts|onboarding) när CI tar skärmdumpar.
    static let screen: String? = UserDefaults.standard.string(forKey: "demoScreen")
}

enum Session {
    static var token: String? {
        get { Keychain.get("session") }
        set { Keychain.set(newValue, for: "session") }
    }
}

enum Config {
    static var serverURL: String {
        let s = (Bundle.main.object(forInfoDictionaryKey: "HAServerURL") as? String) ?? ""
        return s.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
    }
    static let privacyURL = URL(string: serverURL + "/integritet")!
    static let supportURL = URL(string: serverURL + "/support")!
    static let guideURL = URL(string: serverURL + "/kom-igang")!
}

enum APIError: LocalizedError {
    case unauthorized
    case server(Int, String)

    var errorDescription: String? {
        switch self {
        case .unauthorized: return "Inte inloggad."
        case let .server(code, body): return "Servern svarade \(code): \(body.prefix(160))"
        }
    }
}

enum API {
    private struct Empty: Encodable {}

    static func request<R: Decodable>(_ method: String, _ path: String, auth: Bool = true) async throws -> R {
        try await request(method, path, body: Optional<Empty>.none, auth: auth)
    }

    static func request<B: Encodable, R: Decodable>(_ method: String, _ path: String, body: B?, auth: Bool = true) async throws -> R {
        guard let url = URL(string: Config.serverURL + path) else { throw APIError.server(0, "Ogiltig URL") }
        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = method
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        if auth {
            guard let token = Session.token else { throw APIError.unauthorized }
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw APIError.unauthorized }
        guard (200..<300).contains(code) else { throw APIError.server(code, String(data: data, encoding: .utf8) ?? "") }
        return try JSONDecoder().decode(R.self, from: data)
    }
}
