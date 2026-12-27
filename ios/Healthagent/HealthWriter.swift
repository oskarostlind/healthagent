import Foundation
import HealthKit
import CoreLocation

/// Skriver ihopslagna pass till Apple Hälsa, så att appar som läser därifrån (t.ex. Strava) får ett enda pass.
/// Klockans delpass ligger kvar: HealthKit låter bara en app radera det den själv har sparat.
/// Passet märks med `mergedKey` = det sammanslagna passets id på servern, så att det kan hittas, hoppas över vid synk
/// och raderas vid "Dela upp".
enum HealthWriter {
    static let mergedKey = "HealthagentMergedID"
    static let partsKey = "HealthagentParts"

    private static var store: HKHealthStore { SyncEngine.shared.store }

    /// Pass som Healthagent själv har skrivit (ska aldrig laddas upp som egna pass).
    static func isOwnMerged(_ w: HKWorkout) -> Bool { w.metadata?[mergedKey] != nil }

    private static let copiedTypes: [HKQuantityTypeIdentifier] = [
        .heartRate, .activeEnergyBurned, .distanceWalkingRunning, .distanceCycling,
    ]

    static var shareTypes: Set<HKSampleType> {
        var s: Set<HKSampleType> = [HKObjectType.workoutType(), HKSeriesType.workoutRoute()]
        for id in copiedTypes { s.insert(HKQuantityType(id)) }
        return s
    }

    enum WriteError: LocalizedError {
        case unavailable, denied, partsMissing
        var errorDescription: String? {
            switch self {
            case .unavailable: return "Hälsa är inte tillgängligt på den här enheten."
            case .denied: return "Healthagent får inte spara pass i Hälsa. Slå på det i Inställningar → Hälsa → Dataåtkomst → Healthagent."
            case .partsMissing: return "Delpassen finns inte i Hälsa på den här telefonen, så passet kunde inte sparas där."
            }
        }
    }

    /// Ber om skrivåtkomst (dialogen visas bara första gången).
    static func authorize() async throws {
        guard HKHealthStore.isHealthDataAvailable() else { throw WriteError.unavailable }
        try await store.requestAuthorization(toShare: shareTypes, read: [])
        guard store.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized else { throw WriteError.denied }
    }

    /// Ser till att det sammanslagna passet finns i Hälsa med rätt delar. Returnerar true om något skrevs.
    @discardableResult
    static func ensureWritten(mergedId: String, parts: [String]) async throws -> Bool {
        let existing = try await written(mergedId)
        let key = parts.joined(separator: ",")
        if existing.contains(where: { ($0.metadata?[partsKey] as? String) == key }) { return false }
        for w in existing { try await deleteWorkout(w) }
        try await write(mergedId: mergedId, parts: parts)
        return true
    }

    /// Raderar det sammanslagna passet (och dess kopierade mätpunkter) ur Hälsa.
    static func remove(mergedId: String) async throws {
        for w in try await written(mergedId) { try await deleteWorkout(w) }
    }

    // MARK: - Läsa

    private static func written(_ mergedId: String) async throws -> [HKWorkout] {
        let p = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForObjects(from: HKSource.default()),
            HKQuery.predicateForObjects(withMetadataKey: mergedKey, allowedValues: [mergedId]),
        ])
        return try await HKSampleQueryDescriptor(predicates: [.workout(p)], sortDescriptors: []).result(for: store)
    }

    private static func partWorkouts(_ ids: [String]) async throws -> [HKWorkout] {
        let uuids = Set(ids.compactMap(UUID.init(uuidString:)))
        guard uuids.count == ids.count else { throw WriteError.partsMissing }
        let ws = try await HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForObjects(with: uuids))],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        ).result(for: store)
        guard ws.count == ids.count else { throw WriteError.partsMissing }
        return ws
    }

    /// Mätpunkter av en typ under passet, från passets egen källa (klockan), så att andra appars kopior inte följer med.
    private static func samples(_ id: HKQuantityTypeIdentifier, in w: HKWorkout) async -> [HKQuantitySample] {
        let p = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForSamples(withStart: w.startDate, end: w.endDate, options: [.strictStartDate]),
            HKQuery.predicateForObjects(from: [w.sourceRevision.source]),
        ])
        let d = HKSampleQueryDescriptor(predicates: [.quantitySample(type: HKQuantityType(id), predicate: p)],
                                        sortDescriptors: [SortDescriptor(\.startDate, order: .forward)])
        return (try? await d.result(for: store)) ?? []
    }

    private static func routeLocations(_ w: HKWorkout) async -> [CLLocation] {
        let routes: [HKWorkoutRoute] = (try? await HKSampleQueryDescriptor(
            predicates: [.workoutRoute(HKQuery.predicateForObjects(from: w))], sortDescriptors: []
        ).result(for: store)) ?? []
        var all: [CLLocation] = []
        for route in routes {
            let q = HKWorkoutRouteQueryDescriptor(route)
            do {
                for try await loc in q.results(for: store) { all.append(loc) }
            } catch {
                continue
            }
        }
        return all.sorted { $0.timestamp < $1.timestamp }
    }

    // MARK: - Skriva

    private static func write(mergedId: String, parts ids: [String]) async throws {
        let parts = try await partWorkouts(ids)
        guard let first = parts.first, let last = parts.last else { throw WriteError.partsMissing }
        let type = first.workoutActivityType
        let distanceId: HKQuantityTypeIdentifier = type == .cycling ? .distanceCycling : .distanceWalkingRunning

        // Händelser: delarnas egna (de har absoluta tider) + paus under glappet mellan delarna.
        var events: [HKWorkoutEvent] = []
        for (i, w) in parts.enumerated() {
            events.append(contentsOf: (w.workoutEvents ?? []).filter { $0.dateInterval.start >= first.startDate && $0.dateInterval.end <= last.endDate })
            if i + 1 < parts.count, parts[i + 1].startDate > w.endDate {
                events.append(HKWorkoutEvent(type: .pause, dateInterval: DateInterval(start: w.endDate, duration: 0), metadata: nil))
                events.append(HKWorkoutEvent(type: .resume, dateInterval: DateInterval(start: parts[i + 1].startDate, duration: 0), metadata: nil))
            }
        }
        events.sort { $0.dateInterval.start < $1.dateInterval.start }

        // Totaler från passen själva: för löpband via GymKit är det bandets distans, som är mer rätt än klockans mätpunkter.
        let meters = parts.reduce(0.0) { $0 + ($1.statistics(for: HKQuantityType(distanceId))?.sumQuantity()?.doubleValue(for: .meter()) ?? 0) }
        let kcal = parts.reduce(0.0) { $0 + ($1.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie()) ?? 0) }
        let indoor = parts.allSatisfy { ($0.metadata?[HKMetadataKeyIndoorWorkout] as? NSNumber)?.boolValue == true }

        let metadata: [String: Any] = [
            mergedKey: mergedId,
            partsKey: ids.joined(separator: ","),
            HKMetadataKeyIndoorWorkout: NSNumber(value: indoor),
        ]
        let workout = HKWorkout(
            activityType: type,
            start: first.startDate,
            end: last.endDate,
            workoutEvents: events,
            totalEnergyBurned: kcal > 0 ? HKQuantity(unit: .kilocalorie(), doubleValue: kcal) : nil,
            totalDistance: meters > 0 ? HKQuantity(unit: .meter(), doubleValue: meters) : nil,
            metadata: metadata
        )
        try await store.save(workout)

        // Kopior av klockans mätpunkter, kopplade till det nya passet (puls, distans, energi).
        // Distansen skalas per del så att den summerar till passets total (GymKit: klockans mätpunkter är för korta).
        var copies: [HKSample] = []
        for w in parts {
            for id in copiedTypes {
                if (id == .distanceWalkingRunning || id == .distanceCycling), id != distanceId { continue }
                let src = await samples(id, in: w)
                guard !src.isEmpty else { continue }
                var scale = 1.0
                if id == distanceId {
                    let raw = src.reduce(0.0) { $0 + $1.quantity.doubleValue(for: .meter()) }
                    let total = w.statistics(for: HKQuantityType(id))?.sumQuantity()?.doubleValue(for: .meter()) ?? raw
                    if raw > 0, total > 0, abs(total / raw - 1) > 0.02 { scale = total / raw }
                }
                let unit = unitFor(id)
                for s in src {
                    let v = s.quantity.doubleValue(for: unit) * scale
                    copies.append(HKQuantitySample(type: HKQuantityType(id), quantity: HKQuantity(unit: unit, doubleValue: v),
                                                   start: s.startDate, end: s.endDate))
                }
            }
        }
        if !copies.isEmpty {
            for chunk in stride(from: 0, to: copies.count, by: 2000).map({ Array(copies[$0..<min($0 + 2000, copies.count)]) }) {
                try await addSamples(chunk, to: workout)
            }
        }

        // Rutt (utomhuspass).
        var locations: [CLLocation] = []
        for w in parts { locations.append(contentsOf: await routeLocations(w)) }
        if !locations.isEmpty {
            let builder = HKWorkoutRouteBuilder(healthStore: store, device: nil)
            try await builder.insertRouteData(locations)
            _ = try await builder.finishRoute(with: workout, metadata: nil)
        }
    }

    private static func unitFor(_ id: HKQuantityTypeIdentifier) -> HKUnit {
        switch id {
        case .heartRate: return HKUnit.count().unitDivided(by: .minute())
        case .activeEnergyBurned: return .kilocalorie()
        default: return .meter()
        }
    }

    private static func addSamples(_ samples: [HKSample], to workout: HKWorkout) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            store.add(samples, to: workout) { _, error in
                if let error { cont.resume(throwing: error) } else { cont.resume() }
            }
        }
    }

    private static func deleteWorkout(_ w: HKWorkout) async throws {
        let linked = HKQuery.predicateForObjects(from: w)
        for id in copiedTypes {
            _ = try? await store.deleteObjects(of: HKQuantityType(id), predicate: linked)
        }
        _ = try? await store.deleteObjects(of: HKSeriesType.workoutRoute(), predicate: linked)
        try await store.delete(w)
    }
}
