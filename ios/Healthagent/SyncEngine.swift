import Foundation
import HealthKit

struct SyncResult: Codable, Sendable {
    var metrics: Int = 0
    var workouts: Int = 0
    var nights: Int = 0
}

private struct MetricRow: Encodable { let day: String; let metric: String; let value: Double; let unit: String }

private struct WorkoutRow: Encodable {
    let id: String
    let activity: String
    let start: String
    let end: String
    let durationS: Double
    let distanceM: Double?
    let activeKcal: Double?
    let avgHr: Double?
    let maxHr: Double?
    let elevationM: Double?
    let avgPowerW: Double?
    let avgSpeedMps: Double?
    let indoor: Bool?
    let source: String?
}

private struct SleepRow: Encodable {
    let night: String
    let start: String?
    let end: String?
    let inBedMin: Double?
    let asleepMin: Double?
    let coreMin: Double?
    let deepMin: Double?
    let remMin: Double?
    let awakeMin: Double?
    let source: String?
}

private struct Payload: Encodable {
    let device: String
    let appBuild: String
    let reason: String
    let metrics: [MetricRow]
    let workouts: [WorkoutRow]
    let sleep: [SleepRow]
    var bgLog: [String] = []
}

/// Logg över bakgrundsväckningar (diagnostik): sparas lokalt och skickas med nästa synk, syns i get_sync_status.
enum BgLog {
    private static let key = "bgLog"
    private static let lock = NSLock()
    static func add(_ entry: String) {
        lock.lock(); defer { lock.unlock() }
        let f = ISO8601DateFormatter()
        var list = UserDefaults.standard.stringArray(forKey: key) ?? []
        list.append("\(f.string(from: Date())) \(entry)")
        if list.count > 100 { list.removeFirst(list.count - 100) }
        UserDefaults.standard.set(list, forKey: key)
    }
    /// Tar ut alla poster (så att två samtidiga synkar inte skickar samma rader).
    static func take() -> [String] {
        lock.lock(); defer { lock.unlock() }
        let list = UserDefaults.standard.stringArray(forKey: key) ?? []
        UserDefaults.standard.removeObject(forKey: key)
        return list
    }
    /// Lägger tillbaka poster som inte kunde skickas (före nya som tillkommit under tiden).
    static func restore(_ entries: [String]) {
        guard !entries.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        var list = entries + (UserDefaults.standard.stringArray(forKey: key) ?? [])
        if list.count > 100 { list.removeFirst(list.count - 100) }
        UserDefaults.standard.set(list, forKey: key)
    }
}

enum SyncError: LocalizedError {
    case unavailable
    case notConfigured
    case unauthorized
    case server(Int, String)

    var errorDescription: String? {
        switch self {
        case .unavailable: return "Hälsodata finns inte på den här enheten."
        case .notConfigured: return "Inte inloggad."
        case .unauthorized: return "Inloggningen har gått ut."
        case let .server(code, body): return "Servern svarade \(code): \(body.prefix(200))"
        }
    }
}

private enum Stat { case avg, min, max }

private struct QuantitySpec {
    let id: HKQuantityTypeIdentifier
    let key: String
    let unit: HKUnit
    let unitLabel: String
    let cumulative: Bool
    var stats: [Stat] = [.avg]
    var scale: Double = 1
}

private let bpm = HKUnit.count().unitDivided(by: .minute())

private let SPECS: [QuantitySpec] = [
    // Summor per dag
    QuantitySpec(id: .stepCount, key: "steps", unit: .count(), unitLabel: "count", cumulative: true),
    QuantitySpec(id: .distanceWalkingRunning, key: "distance_walking_running_km", unit: .meterUnit(with: .kilo), unitLabel: "km", cumulative: true),
    QuantitySpec(id: .distanceCycling, key: "distance_cycling_km", unit: .meterUnit(with: .kilo), unitLabel: "km", cumulative: true),
    QuantitySpec(id: .distanceSwimming, key: "distance_swimming_m", unit: .meter(), unitLabel: "m", cumulative: true),
    QuantitySpec(id: .activeEnergyBurned, key: "active_energy_kcal", unit: .kilocalorie(), unitLabel: "kcal", cumulative: true),
    QuantitySpec(id: .basalEnergyBurned, key: "basal_energy_kcal", unit: .kilocalorie(), unitLabel: "kcal", cumulative: true),
    QuantitySpec(id: .flightsClimbed, key: "flights_climbed", unit: .count(), unitLabel: "count", cumulative: true),
    QuantitySpec(id: .appleExerciseTime, key: "exercise_min", unit: .minute(), unitLabel: "min", cumulative: true),
    QuantitySpec(id: .appleStandTime, key: "stand_min", unit: .minute(), unitLabel: "min", cumulative: true),
    QuantitySpec(id: .timeInDaylight, key: "daylight_min", unit: .minute(), unitLabel: "min", cumulative: true),
    // Dagsstatistik
    QuantitySpec(id: .heartRate, key: "heart_rate_bpm", unit: bpm, unitLabel: "bpm", cumulative: false, stats: [.avg, .min, .max]),
    QuantitySpec(id: .restingHeartRate, key: "resting_heart_rate_bpm", unit: bpm, unitLabel: "bpm", cumulative: false),
    QuantitySpec(id: .walkingHeartRateAverage, key: "walking_heart_rate_bpm", unit: bpm, unitLabel: "bpm", cumulative: false),
    QuantitySpec(id: .heartRateVariabilitySDNN, key: "hrv_sdnn_ms", unit: .secondUnit(with: .milli), unitLabel: "ms", cumulative: false, stats: [.avg, .min, .max]),
    QuantitySpec(id: .oxygenSaturation, key: "blood_oxygen_pct", unit: .percent(), unitLabel: "%", cumulative: false, stats: [.avg, .min], scale: 100),
    QuantitySpec(id: .respiratoryRate, key: "respiratory_rate_bpm", unit: bpm, unitLabel: "breaths/min", cumulative: false),
    QuantitySpec(id: .vo2Max, key: "vo2max", unit: HKUnit(from: "ml/kg*min"), unitLabel: "ml/kg/min", cumulative: false),
    QuantitySpec(id: .bodyMass, key: "body_mass_kg", unit: .gramUnit(with: .kilo), unitLabel: "kg", cumulative: false),
    QuantitySpec(id: .bodyFatPercentage, key: "body_fat_pct", unit: .percent(), unitLabel: "%", cumulative: false, scale: 100),
    QuantitySpec(id: .walkingSpeed, key: "walking_speed_kmh", unit: HKUnit(from: "km/hr"), unitLabel: "km/h", cumulative: false),
    QuantitySpec(id: .runningSpeed, key: "running_speed_kmh", unit: HKUnit(from: "km/hr"), unitLabel: "km/h", cumulative: false),
    QuantitySpec(id: .runningPower, key: "running_power_w", unit: .watt(), unitLabel: "W", cumulative: false),
    QuantitySpec(id: .runningStrideLength, key: "running_stride_m", unit: .meter(), unitLabel: "m", cumulative: false),
    QuantitySpec(id: .runningGroundContactTime, key: "running_ground_contact_ms", unit: .secondUnit(with: .milli), unitLabel: "ms", cumulative: false),
    QuantitySpec(id: .runningVerticalOscillation, key: "running_vertical_oscillation_cm", unit: .meterUnit(with: .centi), unitLabel: "cm", cumulative: false),
    QuantitySpec(id: .appleSleepingWristTemperature, key: "wrist_temperature_c", unit: .degreeCelsius(), unitLabel: "°C", cumulative: false),
]

actor SyncEngine {
    static let shared = SyncEngine()

    nonisolated let store = HKHealthStore()
    private var running = false
    private var lastRun: Date?
    var streamsRunning = false

    nonisolated var hasRequestedAuthorization: Bool {
        UserDefaults.standard.bool(forKey: "hkRequested")
    }

    nonisolated var readTypes: Set<HKObjectType> {
        var set = Set<HKObjectType>(SPECS.map { HKQuantityType($0.id) })
        set.insert(HKObjectType.workoutType())
        set.insert(HKCategoryType(.sleepAnalysis))
        set.insert(HKQuantityType(.cyclingPower))
        return set.union(streamReadTypes)
    }

    func requestAuthorization() async throws {
        guard HKHealthStore.isHealthDataAvailable() else { throw SyncError.unavailable }
        try await store.requestAuthorization(toShare: [], read: readTypes)
        UserDefaults.standard.set(true, forKey: "hkRequested")
    }

    /// Hämtar de senaste `days` dagarna (inkl. idag), aggregerar per lokal dag och skickar till servern.
    /// Idempotent — servern gör upsert, så samma dag kan skickas många gånger.
    func sync(days: Int, reason: String, force: Bool = false) async throws -> SyncResult {
        guard HKHealthStore.isHealthDataAvailable() else { throw SyncError.unavailable }
        if running { return SyncResult() }
        if !force, let last = lastRun, Date().timeIntervalSince(last) < 5 * 60 { return SyncResult() }
        running = true
        defer { running = false }

        let base = Config.serverURL
        guard let token = Session.token, let url = URL(string: base + "/api/ingest"), base.hasPrefix("http") else {
            throw SyncError.notConfigured
        }

        let cal = Calendar.current
        let end = Date()
        let start = cal.date(byAdding: .day, value: -(max(days, 1) - 1), to: cal.startOfDay(for: end))!

        let metrics = await collectMetrics(start: start, end: end)
        let workouts = (try? await collectWorkouts(start: start, end: end)) ?? []
        let sleep = (try? await collectSleep(start: start, end: end)) ?? []

        let device = "iOS \(ProcessInfo.processInfo.operatingSystemVersionString)"
        let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "?"

        var total = SyncResult()
        let chunkSize = 4000
        var offset = 0
        repeat {
            let chunk = Array(metrics[offset..<min(offset + chunkSize, metrics.count)])
            // Pass och sömn skickas med sista anropet, så att sync_log:s senaste rad visar hela synken.
            let last = offset + chunkSize >= metrics.count
            var payload = Payload(device: device, appBuild: build, reason: reason, metrics: chunk,
                                  workouts: last ? workouts : [], sleep: last ? sleep : [])
            let logs = last ? BgLog.take() : []
            payload.bgLog = logs
            let r: SyncResult
            do { r = try await post(payload, to: url, token: token) } catch { BgLog.restore(logs); throw error }
            total.metrics += r.metrics
            total.workouts += r.workouts
            total.nights += r.nights
            offset += chunkSize
        } while offset < metrics.count

        lastRun = Date()
        UserDefaults.standard.set(Date(), forKey: "lastSync")
        if reason == "observer" || reason == "bg-refresh" {
            _ = await uploadPendingStreams(max: 2, trigger: reason)
        }
        return total
    }

    /// Snabbväg när ett pass eller en rutt sparas i Hälsa: passlistan för idag och igår + serierna för de nya passen.
    /// Hålls kort (iOS ger ca 30 s i bakgrunden) och påverkar inte den vanliga synkens 5-minutersspärr.
    func syncWorkoutsNow(reason: String) async {
        guard HKHealthStore.isHealthDataAvailable(), let token = Session.token,
              let url = URL(string: Config.serverURL + "/api/ingest") else { return }
        let cal = Calendar.current
        let end = Date()
        let start = cal.date(byAdding: .day, value: -1, to: cal.startOfDay(for: end))!
        if let workouts = try? await collectWorkouts(start: start, end: end), !workouts.isEmpty {
            let device = "iOS \(ProcessInfo.processInfo.operatingSystemVersionString)"
            let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "?"
            var payload = Payload(device: device, appBuild: build, reason: reason, metrics: [], workouts: workouts, sleep: [])
            let logs = BgLog.take()
            payload.bgLog = logs
            do {
                _ = try await post(payload, to: url, token: token)
                BgLog.add("\(reason): skickade \(workouts.count) pass")
            } catch {
                BgLog.restore(logs)
                BgLog.add("\(reason): fel vid skick: \(error.localizedDescription)")
            }
        } else {
            BgLog.add("\(reason): inga pass hittades (Hälsa låst?)")
        }
        var r = await uploadPendingStreams(max: 2, since: start, trigger: reason)
        var sent = r.sent
        for _ in 0..<6 where !Task.isCancelled {
            if r.remaining < 0 {
                // En annan väckning laddar redan upp – vänta på den (max ~15 s) och kontrollera sedan att inget återstår.
                BgLog.add("\(reason): serier – väntar på pågående uppladdning")
                for _ in 0..<30 where streamsRunning && !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 500_000_000)
                }
            } else if r.waitS > 0 {
                // Passet sparades nyss: väckningen kommer inom några sekunder efter passets slut, före 15-sekundersgränsen.
                BgLog.add("\(reason): serier – passet är för färskt, väntar \(Int(r.waitS.rounded(.up))) s")
                try? await Task.sleep(nanoseconds: UInt64(r.waitS * 1_000_000_000))
            } else if r.sent == 0 && r.remaining > 0 {
                // Inget gick upp fast något återstår (Hälsa eller servern svarade inte) – försök igen strax.
                BgLog.add("\(reason): serier – försöker igen om 3 s")
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            } else {
                break
            }
            r = await uploadPendingStreams(max: 2, since: start, trigger: reason)
            sent += r.sent
        }
        // Återstår något försöker appen igen när telefonen låses upp (se AppDelegate).
        UserDefaults.standard.set(r.remaining != 0, forKey: "streamsPending")
        BgLog.add(r.remaining < 0 ? "\(reason): serier – annan uppladdning pågår fortfarande" : "\(reason): serier \(sent) uppladdade, \(r.remaining) kvar")
    }

    private func post(_ payload: Payload, to url: URL, token: String) async throws -> SyncResult {
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(payload)
        let (data, response) = try await URLSession.shared.data(for: req)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw SyncError.unauthorized }
        guard code == 200 else { throw SyncError.server(code, String(data: data, encoding: .utf8) ?? "") }
        return (try? JSONDecoder().decode(SyncResult.self, from: data)) ?? SyncResult()
    }

    // MARK: - Dagliga mått

    private func collectMetrics(start: Date, end: Date) async -> [MetricRow] {
        var rows: [MetricRow] = []
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        for spec in SPECS {
            let type = HKQuantityType(spec.id)
            let options: HKStatisticsOptions = spec.cumulative
                ? .cumulativeSum
                : [.discreteAverage, .discreteMin, .discreteMax]
            let descriptor = HKStatisticsCollectionQueryDescriptor(
                predicate: HKSamplePredicate.quantitySample(type: type, predicate: predicate),
                options: options,
                anchorDate: start,
                intervalComponents: DateComponents(day: 1)
            )
            guard let collection = try? await descriptor.result(for: store) else { continue }
            collection.enumerateStatistics(from: start, to: end) { stats, _ in
                let day = Fmt.day(stats.startDate)
                if spec.cumulative {
                    if let q = stats.sumQuantity() {
                        rows.append(MetricRow(day: day, metric: spec.key, value: q.doubleValue(for: spec.unit) * spec.scale, unit: spec.unitLabel))
                    }
                    return
                }
                let single = spec.stats == [.avg]
                for stat in spec.stats {
                    let q: HKQuantity?
                    let suffix: String
                    switch stat {
                    case .avg: q = stats.averageQuantity(); suffix = "_avg"
                    case .min: q = stats.minimumQuantity(); suffix = "_min"
                    case .max: q = stats.maximumQuantity(); suffix = "_max"
                    }
                    guard let q else { continue }
                    rows.append(MetricRow(day: day, metric: single ? spec.key : spec.key + suffix,
                                          value: q.doubleValue(for: spec.unit) * spec.scale, unit: spec.unitLabel))
                }
            }
        }
        return rows
    }

    // MARK: - Träningspass

    private func collectWorkouts(start: Date, end: Date) async throws -> [WorkoutRow] {
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.workout(predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        // Pass som Healthagent själv sparat (ihopslagna) finns redan på servern.
        let workouts = try await descriptor.result(for: store).filter { !HealthWriter.isOwnMerged($0) }
        return workouts.map { w in
            func avg(_ id: HKQuantityTypeIdentifier, _ unit: HKUnit) -> Double? {
                w.statistics(for: HKQuantityType(id))?.averageQuantity()?.doubleValue(for: unit)
            }
            let hr = w.statistics(for: HKQuantityType(.heartRate))
            let kcal = w.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie())
                ?? w.totalEnergyBurned?.doubleValue(for: .kilocalorie())
            let elevation = (w.metadata?[HKMetadataKeyElevationAscended] as? HKQuantity)?.doubleValue(for: .meter())
            let indoor = (w.metadata?[HKMetadataKeyIndoorWorkout] as? NSNumber)?.boolValue
            let mps = HKUnit.meter().unitDivided(by: .second())
            return WorkoutRow(
                id: w.uuid.uuidString,
                activity: activityName(w.workoutActivityType),
                start: Fmt.iso(w.startDate),
                end: Fmt.iso(w.endDate),
                durationS: w.duration,
                distanceM: w.totalDistance?.doubleValue(for: .meter()),
                activeKcal: kcal,
                avgHr: hr?.averageQuantity()?.doubleValue(for: bpm),
                maxHr: hr?.maximumQuantity()?.doubleValue(for: bpm),
                elevationM: elevation,
                avgPowerW: avg(.runningPower, .watt()) ?? avg(.cyclingPower, .watt()),
                avgSpeedMps: avg(.runningSpeed, mps) ?? avg(.cyclingSpeed, mps),
                indoor: indoor,
                source: w.sourceRevision.source.name
            )
        }
    }

    // MARK: - Sömn

    private struct SleepAcc {
        var name = ""
        var inBed = 0.0, unspecified = 0.0, awake = 0.0, core = 0.0, deep = 0.0, rem = 0.0
        var start: Date?
        var end: Date?
        var asleep: Double { unspecified + core + deep + rem }
        var hasStages: Bool { core + deep + rem > 0 }
    }

    private func collectSleep(start: Date, end: Date) async throws -> [SleepRow] {
        let from = Calendar.current.date(byAdding: .hour, value: -18, to: start)!
        let predicate = HKQuery.predicateForSamples(withStart: from, end: end, options: [])
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        let samples = try await descriptor.result(for: store)
        let firstNight = Fmt.day(start)

        // natt → källa → summor. Natten räknas till dagen man vaknar.
        var nights: [String: [String: SleepAcc]] = [:]
        for s in samples {
            // +6 h: ett pass som slutar 23:55 hör till natten som slutar nästa morgon, en tupplur 15:00 till samma dag.
            let night = Fmt.day(s.endDate.addingTimeInterval(6 * 3600))
            guard night >= firstNight else { continue }
            let source = s.sourceRevision.source.bundleIdentifier
            var acc = nights[night]?[source] ?? SleepAcc(name: s.sourceRevision.source.name)
            let minutes = s.endDate.timeIntervalSince(s.startDate) / 60
            let value = HKCategoryValueSleepAnalysis(rawValue: s.value) ?? .asleepUnspecified
            switch value {
            case .inBed: acc.inBed += minutes
            case .awake: acc.awake += minutes
            case .asleepCore: acc.core += minutes
            case .asleepDeep: acc.deep += minutes
            case .asleepREM: acc.rem += minutes
            default: acc.unspecified += minutes
            }
            if value != .inBed || acc.start == nil {
                acc.start = min(acc.start ?? s.startDate, s.startDate)
                acc.end = max(acc.end ?? s.endDate, s.endDate)
            }
            nights[night, default: [:]][source] = acc
        }

        // Flera källor (klocka, telefon, andra appar) överlappar — välj en per natt i stället för att summera.
        return nights.compactMap { night, sources in
            guard let best = sources.values.max(by: { a, b in
                if a.hasStages != b.hasStages { return !a.hasStages }
                return a.asleep < b.asleep
            }), best.asleep > 0 || best.inBed > 0 else { return nil }
            let stages = best.hasStages
            return SleepRow(
                night: night,
                start: best.start.map(Fmt.iso),
                end: best.end.map(Fmt.iso),
                inBedMin: best.inBed > 0 ? best.inBed : nil,
                asleepMin: best.asleep,
                coreMin: stages ? best.core : nil,
                deepMin: stages ? best.deep : nil,
                remMin: stages ? best.rem : nil,
                awakeMin: best.awake > 0 ? best.awake : nil,
                source: best.name
            )
        }.sorted { $0.night < $1.night }
    }
}

enum Fmt {
    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    static func day(_ d: Date) -> String { dayFormatter.string(from: d) }
    static func iso(_ d: Date) -> String { isoFormatter.string(from: d) }
}

func activityName(_ t: HKWorkoutActivityType) -> String {
    switch t {
    case .running: return "running"
    case .walking: return "walking"
    case .hiking: return "hiking"
    case .cycling: return "cycling"
    case .swimming: return "swimming"
    case .traditionalStrengthTraining: return "strength"
    case .functionalStrengthTraining: return "functional_strength"
    case .highIntensityIntervalTraining: return "hiit"
    case .coreTraining: return "core"
    case .crossTraining: return "cross_training"
    case .mixedCardio: return "mixed_cardio"
    case .yoga: return "yoga"
    case .pilates: return "pilates"
    case .flexibility: return "flexibility"
    case .cooldown: return "cooldown"
    case .elliptical: return "elliptical"
    case .rowing: return "rowing"
    case .stairClimbing: return "stair_climbing"
    case .crossCountrySkiing: return "cross_country_skiing"
    case .downhillSkiing: return "downhill_skiing"
    case .snowboarding: return "snowboarding"
    case .skatingSports: return "skating"
    case .dance, .socialDance, .cardioDance: return "dance"
    case .soccer: return "soccer"
    case .hockey: return "hockey"
    case .tennis: return "tennis"
    case .paddleSports: return "paddle_sports"
    case .martialArts: return "martial_arts"
    case .boxing: return "boxing"
    case .climbing: return "climbing"
    case .fishing: return "fishing"
    case .hunting: return "hunting"
    case .other: return "other"
    default: return "type_\(t.rawValue)"
    }
}
