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
        BackgroundSync.startObservers()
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

    static func scheduleRefresh() {
        let req = BGAppRefreshTaskRequest(identifier: refreshID)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    /// Observer-queries + bakgrundsleverans: iOS väcker appen när ny data finns (ungefär en gång i timmen).
    static func startObservers() {
        guard HKHealthStore.isHealthDataAvailable(), SyncEngine.shared.hasRequestedAuthorization else { return }
        let store = SyncEngine.shared.store
        let types: [HKSampleType] = [
            HKQuantityType(.stepCount),
            HKQuantityType(.activeEnergyBurned),
            HKQuantityType(.restingHeartRate),
            HKQuantityType(.heartRateVariabilitySDNN),
            HKCategoryType(.sleepAnalysis),
            HKObjectType.workoutType(),
        ]
        for type in types {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
                guard error == nil else { completion(); return }
                Task {
                    _ = try? await SyncEngine.shared.sync(days: 3, reason: "observer")
                    completion()
                }
            }
            store.execute(query)
            store.enableBackgroundDelivery(for: type, frequency: .hourly) { _, _ in }
        }
    }
}
