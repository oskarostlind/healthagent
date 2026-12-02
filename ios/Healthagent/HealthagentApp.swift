import SwiftUI
import HealthKit
import BackgroundTasks

@main
struct HealthagentApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { model.appBecameActive() }
            if phase == .background { BackgroundSync.scheduleRefresh() }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Måste registreras direkt vid uppstart för att bakgrundsleverans ska väcka appen.
        BackgroundSync.registerTasks()
        BgLog.add("start: \(application.applicationState == .background ? "i bakgrunden (väckt av iOS)" : "i förgrunden")")
        BackgroundSync.startObservers()
        // Hälsa går inte att läsa medan telefonen är låst. Blev passdetaljer kvar försöker vi igen vid upplåsning.
        NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { _ in
            guard UserDefaults.standard.bool(forKey: "streamsPending") else { return }
            BgLog.add("unlocked: passdetaljer återstår, försöker igen")
            Task {
                let bg = await BackgroundSync.beginBackgroundTime("unlocked")
                await SyncEngine.shared.syncWorkoutsNow(reason: "unlocked")
                await BackgroundSync.endBackgroundTime(bg)
            }
        }
        return true
    }
}

enum BackgroundSync {
    static let refreshID = "se.oskarostlind.healthagent.refresh"

    static func registerTasks() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshID, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            scheduleRefresh()
            let work = Task {
                _ = try? await SyncEngine.shared.sync(days: 3, reason: "bg-refresh")
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    @MainActor static func beginBackgroundTime(_ name: String) -> UIBackgroundTaskIdentifier {
        var id = UIBackgroundTaskIdentifier.invalid
        id = UIApplication.shared.beginBackgroundTask(withName: name) {
            BgLog.add("\(name): bakgrundstiden tog slut")
            UIApplication.shared.endBackgroundTask(id)
        }
        return id
    }

    @MainActor static func endBackgroundTime(_ id: UIBackgroundTaskIdentifier) {
        if id != .invalid { UIApplication.shared.endBackgroundTask(id) }
    }

    static func scheduleRefresh() {
        let req = BGAppRefreshTaskRequest(identifier: refreshID)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    /// Observer-queries + bakgrundsleverans. Träningspass och rutter väcker appen direkt när de sparas i Hälsa
    /// (så snart telefonen är upplåst); övrig data ungefär en gång i timmen.
    static func startObservers() {
        guard HKHealthStore.isHealthDataAvailable(), SyncEngine.shared.hasRequestedAuthorization else { return }
        let store = SyncEngine.shared.store
        let hourly: [HKSampleType] = [
            HKQuantityType(.stepCount),
            HKQuantityType(.activeEnergyBurned),
            HKQuantityType(.restingHeartRate),
            HKQuantityType(.heartRateVariabilitySDNN),
            HKCategoryType(.sleepAnalysis),
        ]
        for type in hourly {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
                guard error == nil else { completion(); return }
                Task {
                    let bg = await BackgroundSync.beginBackgroundTime("observer")
                    _ = try? await SyncEngine.shared.sync(days: 3, reason: "observer")
                    completion()
                    await BackgroundSync.endBackgroundTime(bg)
                }
            }
            store.execute(query)
            store.enableBackgroundDelivery(for: type, frequency: .hourly) { _, _ in }
        }
        // Pass: sparas passet först och rutten en stund senare → två väckningar; den andra kompletterar med GPS.
        let immediate: [(HKSampleType, String)] = [
            (HKObjectType.workoutType(), "workout-saved"),
            (HKSeriesType.workoutRoute(), "route-saved"),
        ]
        for (type, reason) in immediate {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
                if let error {
                    BgLog.add("\(reason): observer-fel \(error.localizedDescription)")
                    completion()
                    return
                }
                BgLog.add("\(reason): väckt")
                let started = Date()
                Task {
                    // Be iOS om bakgrundstid så att appen inte fryses mitt i uppladdningen.
                    let bg = await BackgroundSync.beginBackgroundTime(reason)
                    defer { Task { await BackgroundSync.endBackgroundTime(bg) } }
                    if await MainActor.run(body: { !UIApplication.shared.isProtectedDataAvailable }) {
                        BgLog.add("\(reason): telefonen är låst")
                    }
                    // Max ~25 s: iOS stryper bakgrundsleveransen om appen inte svarar i tid.
                    await withTaskGroup(of: Void.self) { group in
                        group.addTask { await SyncEngine.shared.syncWorkoutsNow(reason: reason) }
                        group.addTask { _ = try? await Task.sleep(nanoseconds: 25_000_000_000) }
                        await group.next()
                        group.cancelAll()
                    }
                    BgLog.add("\(reason): klar på \(Int(Date().timeIntervalSince(started))) s")
                    completion()
                }
            }
            store.execute(query)
            store.enableBackgroundDelivery(for: type, frequency: .immediate) { ok, error in
                if !ok { BgLog.add("\(reason): bakgrundsleverans kunde inte aktiveras: \(error?.localizedDescription ?? "?")") }
            }
        }
    }
}
