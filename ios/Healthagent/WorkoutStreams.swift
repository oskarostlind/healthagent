import Foundation
import HealthKit
import CoreLocation

// Rådata per träningspass: serier (puls, distans, steg, fart, effekt, löpdynamik), GPS-rutt, händelser och aktiviteter.
// Ett pass per anrop till /api/workout-streams, deflate-komprimerat. Servern talar om vilka pass den redan har,
// så uppladdningen är idempotent och tål ominstallation.

private struct S: Encodable { var t: [Double] = []; var v: [Double] = [] }
private struct IS: Encodable { var t0: [Double] = []; var t1: [Double] = []; var v: [Double] = [] }
private struct RouteOut: Encodable {
    var t: [Double] = []; var lat: [Double] = []; var lon: [Double] = []
    var alt: [Double?] = []; var spd: [Double?] = []; var hacc: [Double?] = []
}
private struct EventOut: Encodable { let type: String; let t0: Double; let t1: Double }
private struct ActivityOut: Encodable { let type: String; let t0: Double; let t1: Double; let events: [EventOut] }

private struct StreamsOut: Encodable {
    let v = 1
    var hr: S?
    var distance: IS?
    var steps: IS?
    var speed: S?
    var power: S?
    var stride: S?
    var gct: S?
    var vo: S?
    var route: RouteOut?
    var events: [EventOut]?
    var activities: [ActivityOut]?
}

private struct UploadOut: Encodable {
    let clientVersion = StreamConfig.clientVersion
    var diag: [String: String] = [:]
    let workoutId: String
    let activity: String
    let start: String
    let end: String
    let durationS: Double
    let distanceM: Double?
    let indoor: Bool?
    let streams: StreamsOut
}

private struct HaveIDs: Decodable { let ids: [String] }

/// En kvantitet ur en (ev. serie-)sampel, med källa.
private struct Q { let start: Date; let end: Date; let value: Double; let source: String }

/// Pass som laddats upp utan rutt för att telefonen var låst (väntar på komplettering).
enum NoRouteYet {
    private static let key = "noRouteYet"
    static func contains(_ id: UUID) -> Bool { (UserDefaults.standard.stringArray(forKey: key) ?? []).contains(id.uuidString) }
    static func insert(_ id: UUID) {
        var list = UserDefaults.standard.stringArray(forKey: key) ?? []
        list.append(id.uuidString)
        UserDefaults.standard.set(Array(list.suffix(50)), forKey: key)
    }
}

private final class Box<T>: @unchecked Sendable {
    var value: T
    let lock = NSLock()
    init(_ v: T) { value = v }
}

enum StreamConfig {
    /// Historik bakåt för engångs-backfill.
    static let backfillStart: Date = {
        var c = DateComponents(); c.year = 2025; c.month = 11; c.day = 3
        return Calendar.current.date(from: c) ?? Date(timeIntervalSince1970: 1_762_128_000)
    }()
    /// Löpning först, sedan promenad/vandring, cykel, skidor.
    /// Höjs när uppladdningen ändras, så att servern ber om nya serier för pass från äldre versioner.
    static let clientVersion = 4
    /// Så gammalt måste ett pass vara innan serierna läses (klockan för över mätpunkter en stund efter att passet sparats).
    static let minAgeS: Double = 15
    static let priority: [HKWorkoutActivityType] = [.running, .walking, .hiking, .cycling, .crossCountrySkiing, .downhillSkiing, .snowboarding]
}

extension SyncEngine {
    nonisolated var streamReadTypes: Set<HKObjectType> {
        var s: Set<HKObjectType> = [
            HKSeriesType.workoutRoute(),
            HKQuantityType(.distanceDownhillSnowSports),
            HKQuantityType(.cyclingSpeed),
            HKQuantityType(.cyclingCadence),
        ]
        if #available(iOS 18.0, *) { s.insert(HKQuantityType(.distanceCrossCountrySkiing)) }
        return s
    }

    /// Frågar om nya Hälsa-tillstånd (t.ex. rutter) om några saknas. Visar bara dialogen när något är obesvarat.
    func requestMissingAuthorizationIfNeeded() async {
        guard HKHealthStore.isHealthDataAvailable(), hasRequestedAuthorization else { return }
        let all = readTypes.union(streamReadTypes)
        let status = try? await store.statusForAuthorizationRequest(toShare: [], read: all)
        if status == .shouldRequest {
            try? await store.requestAuthorization(toShare: [], read: all)
        }
    }

    /// Laddar upp serier för pass som servern saknar. Returnerar antal uppladdade och hur många som återstår.
    /// `waitS` > 0 betyder att ett pass är för färskt (klockan för fortfarande över mätpunkter) – försök igen om så många sekunder.
    /// Misslyckas en förfrågan räknas det som att något återstår, så att anroparen aldrig tror att allt är klart.
    func uploadPendingStreams(max maxCount: Int, since: Date? = nil, trigger: String = "app") async -> (sent: Int, remaining: Int, waitS: Double) {
        guard HKHealthStore.isHealthDataAvailable(), let token = Session.token,
              let url = URL(string: Config.serverURL + "/api/workout-streams") else { return (0, 0, 0) }
        if streamsRunning { return (0, -1, 0) } // upptagen (t.ex. bakgrundssynk) – anroparen kan vänta och försöka igen
        streamsRunning = true
        defer { streamsRunning = false }

        // Vilka pass har servern redan?
        var comps = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "min_client", value: String(StreamConfig.clientVersion))]
        var req = URLRequest(url: comps.url ?? url, timeoutInterval: 30)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let have = try? JSONDecoder().decode(HaveIDs.self, from: data) else {
            BgLog.add("\(trigger): serier – kunde inte hämta listan från servern")
            return (0, 1, 0)
        }
        let done = Set(have.ids)

        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForSamples(withStart: since ?? StreamConfig.backfillStart, end: Date(), options: []),
            NSCompoundPredicate(orPredicateWithSubpredicates: StreamConfig.priority.map { HKQuery.predicateForWorkouts(with: $0) }),
        ])
        let descriptor = HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [SortDescriptor(\.startDate, order: .reverse)])
        guard let workouts = try? await descriptor.result(for: store) else {
            BgLog.add("\(trigger): serier – kunde inte läsa pass ur Hälsa")
            return (0, 1, 0)
        }

        let now = Date()
        let missing = workouts.filter { !done.contains($0.uuid.uuidString) && !HealthWriter.isOwnMerged($0) }
        // Pass yngre än 15 s väntar vi med (klockan för över mätpunkterna), men de räknas som kvar.
        let fresh = missing.filter { now.timeIntervalSince($0.endDate) <= StreamConfig.minAgeS }
        let youngestAge: Double? = fresh.map { now.timeIntervalSince($0.endDate) }.min()
        let waitS: Double = youngestAge.map { StreamConfig.minAgeS - Swift.max($0, 0) + 1 } ?? 0
        let pending = missing
            .filter { now.timeIntervalSince($0.endDate) > StreamConfig.minAgeS }
            .sorted { a, b in
                let pa = StreamConfig.priority.firstIndex(of: a.workoutActivityType) ?? 99
                let pb = StreamConfig.priority.firstIndex(of: b.workoutActivityType) ?? 99
                return pa != pb ? pa < pb : a.startDate > b.startDate
            }

        var sent = 0
        var skipped = 0
        for w in pending {
            if sent >= maxCount || Task.isCancelled { break }
            guard let body = await buildUpload(w, trigger: trigger) else { skipped += 1; continue }
            do {
                let json = try JSONEncoder().encode(body)
                var post = URLRequest(url: url, timeoutInterval: 90)
                post.httpMethod = "POST"
                post.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                if let packed = try? (json as NSData).compressed(using: .zlib) as Data {
                    post.httpBody = packed
                    post.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
                    post.setValue("deflate-raw", forHTTPHeaderField: "X-Payload-Encoding")
                } else {
                    post.httpBody = json
                    post.setValue("application/json", forHTTPHeaderField: "Content-Type")
                }
                let (_, r) = try await URLSession.shared.data(for: post)
                let code = (r as? HTTPURLResponse)?.statusCode ?? 0
                if code == 401 { break }
                if code == 200 { sent += 1 } else { BgLog.add("\(trigger): serier – servern svarade \(code)") }
            } catch {
                BgLog.add("\(trigger): serier – uppladdning avbröts: \(error.localizedDescription)")
                break // nätverksfel: försök igen vid nästa synk
            }
        }
        if sent > 0 { UserDefaults.standard.set(Date(), forKey: "lastStreamUpload") }
        return (sent, max(0, pending.count - sent - skipped) + fresh.count, waitS)
    }

    // MARK: - Bygg payload för ett pass

    private func buildUpload(_ w: HKWorkout, trigger: String) async -> UploadOut? {
        let t0 = w.startDate
        func off(_ d: Date) -> Double { (d.timeIntervalSince(t0) * 10).rounded() / 10 }
        let workoutSource = w.sourceRevision.source.bundleIdentifier
        let indoor = (w.metadata?[HKMetadataKeyIndoorWorkout] as? NSNumber)?.boolValue
        let kind = w.workoutActivityType

        let bpm = HKUnit.count().unitDivided(by: .minute())
        let mps = HKUnit.meter().unitDivided(by: .second())

        var st = StreamsOut()
        var diag: [String: String] = ["workoutSource": workoutSource, "build": (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "?",
                                      "trigger": trigger, "ageS": String(Int(Date().timeIntervalSince(w.endDate)))]

        // Puls (alla källor; i praktiken klockan)
        let (hr, hrErr) = await quantitiesE(.heartRate, unit: bpm, w)
        if let hrErr { diag["hrError"] = hrErr }
        diag["hrRaw"] = String(hr.count)
        diag["hrSources"] = Set(hr.map(\.source)).sorted().joined(separator: ",")
        if !hr.isEmpty {
            var s = S()
            // Puls: alla källor (klockan skriver både via Hälsa och heartratecoordinatord) – dubbletter på samma tid tas bort.
            var seen = Set<Double>()
            for q in hr.sorted(by: { $0.start < $1.start }) {
                let t = off(q.start)
                if seen.insert(t).inserted { s.t.append(t); s.v.append((q.value * 10).rounded() / 10) }
            }
            st.hr = s
        }

        // Distans (kumulativ) – bara från passets egen källa om den finns, annars räknas telefonens steg dubbelt
        let distType: HKQuantityTypeIdentifier? = {
            switch kind {
            case .running, .walking, .hiking: return .distanceWalkingRunning
            case .cycling: return .distanceCycling
            case .downhillSkiing, .snowboarding: return .distanceDownhillSnowSports
            case .crossCountrySkiing:
                if #available(iOS 18.0, *) { return .distanceCrossCountrySkiing }
                return nil
            default: return nil
            }
        }()
        if let distType {
            let d = await quantities(distType, unit: .meter(), w)
            diag["distRaw"] = String(d.count)
            if !d.isEmpty {
                var s = IS()
                for q in prefer(d, source: workoutSource) { s.t0.append(off(q.start)); s.t1.append(off(q.end)); s.v.append((q.value * 100).rounded() / 100) }
                st.distance = s
            }
        }

        // Steg → kadens
        let steps = await quantities(.stepCount, unit: .count(), w)
        if !steps.isEmpty {
            var s = IS()
            for q in prefer(steps, source: workoutSource) { s.t0.append(off(q.start)); s.t1.append(off(q.end)); s.v.append(q.value) }
            st.steps = s
        }

        // Momentana värden
        func series(_ id: HKQuantityTypeIdentifier, _ unit: HKUnit, scale: Double = 1, digits: Double = 100) async -> S? {
            let qs = await quantities(id, unit: unit, w)
            guard !qs.isEmpty else { return nil }
            var s = S()
            for q in prefer(qs, source: workoutSource) { s.t.append(off(q.start)); s.v.append((q.value * scale * digits).rounded() / digits) }
            return s
        }
        if kind == .cycling {
            st.speed = await series(.cyclingSpeed, mps)
            st.power = await series(.cyclingPower, .watt(), digits: 1)
        } else {
            st.speed = await series(.runningSpeed, mps)
            st.power = await series(.runningPower, .watt(), digits: 1)
            st.stride = await series(.runningStrideLength, .meter())
            st.gct = await series(.runningGroundContactTime, .secondUnit(with: .milli), digits: 1)
            st.vo = await series(.runningVerticalOscillation, .meterUnit(with: .centi), digits: 10)
        }

        // GPS-rutt
        let (locations, routeErr) = await routeLocations(w)
        diag["locations"] = String(locations.count)
        if let routeErr { diag["routeError"] = routeErr }
        if routeErr != nil, indoor != true, Date().timeIntervalSince(w.endDate) < 3 * 86400 {
            // Rutten gick inte att läsa (telefonen låst). Första gången laddas passet upp utan karta så att
            // km-tider och puls kommer direkt; servern listar det sedan som ofullständigt och appen laddar upp
            // det igen med rutt när telefonen är upplåst. Under tiden hoppas det över (ingen dubbel uppladdning).
            if NoRouteYet.contains(w.uuid) { return nil }
            NoRouteYet.insert(w.uuid)
        }
        if locations.isEmpty, indoor != true, Date().timeIntervalSince(w.endDate) < 6 * 3600, kind != .walking {
            // Rutten sparas ibland en stund efter passet – försök igen vid nästa synk.
            return nil
        }
        if !locations.isEmpty {
            var r = RouteOut()
            for l in locations {
                r.t.append(off(l.timestamp))
                r.lat.append((l.coordinate.latitude * 1e6).rounded() / 1e6)
                r.lon.append((l.coordinate.longitude * 1e6).rounded() / 1e6)
                r.alt.append(l.verticalAccuracy >= 0 ? (l.altitude * 10).rounded() / 10 : nil)
                r.spd.append(l.speed >= 0 ? (l.speed * 100).rounded() / 100 : nil)
                r.hacc.append(l.horizontalAccuracy >= 0 ? (l.horizontalAccuracy * 10).rounded() / 10 : nil)
            }
            st.route = r
        }

        // Händelser och aktiviteter
        func ev(_ e: HKWorkoutEvent) -> EventOut {
            EventOut(type: eventName(e.type), t0: off(e.dateInterval.start), t1: off(e.dateInterval.end))
        }
        if let events = w.workoutEvents, !events.isEmpty { st.events = events.map(ev) }
        let acts = w.workoutActivities
        if acts.count > 1 {
            st.activities = acts.map { a in
                ActivityOut(type: activityLabel(a.workoutConfiguration.activityType), t0: off(a.startDate),
                            t1: off(a.endDate ?? w.endDate), events: a.workoutEvents.map(ev))
            }
        }

        var out = UploadOut(
            workoutId: w.uuid.uuidString,
            activity: activityLabel(kind),
            start: Fmt.iso(w.startDate),
            end: Fmt.iso(w.endDate),
            durationS: w.endDate.timeIntervalSince(w.startDate),
            distanceM: w.totalDistance?.doubleValue(for: .meter()),
            indoor: indoor,
            streams: st
        )
        out.diag = diag
        return out
    }

    /// Använd bara sampel från passets källa (klockan) om sådana finns.
    private func prefer(_ qs: [Q], source: String) -> [Q] {
        let own = qs.filter { $0.source == source }
        let list = own.isEmpty ? qs : own
        return list.sorted { $0.start < $1.start }
    }

    /// Alla kvantiteter inom passet, med serie-sampel uppdelade i sina enskilda värden.
    private func quantities(_ id: HKQuantityTypeIdentifier, unit: HKUnit, _ w: HKWorkout) async -> [Q] {
        await quantitiesE(id, unit: unit, w).0
    }

    private func quantitiesE(_ id: HKQuantityTypeIdentifier, unit: HKUnit, _ w: HKWorkout) async -> ([Q], String?) {
        let type = HKQuantityType(id)
        let predicate = HKQuery.predicateForSamples(withStart: w.startDate, end: w.endDate, options: [])
        let start = w.startDate
        let end = w.endDate
        let box = Box<[Q]>([])
        let err = Box<String?>(nil)
        return await withCheckedContinuation { (cont: CheckedContinuation<([Q], String?), Never>) in
            let resumed = Box(false)
            let query = HKQuantitySeriesSampleQuery(quantityType: type, predicate: predicate) { _, quantity, interval, sample, done, error in
                box.lock.lock()
                if let quantity, let interval, let sample, interval.start >= start.addingTimeInterval(-1), interval.end <= end.addingTimeInterval(1) {
                    box.value.append(Q(start: interval.start, end: interval.end, value: quantity.doubleValue(for: unit),
                                       source: sample.sourceRevision.source.bundleIdentifier))
                }
                if let error { err.value = error.localizedDescription }
                let finish = (done || error != nil) && !resumed.value
                if finish { resumed.value = true }
                let result = box.value
                let e = err.value
                box.lock.unlock()
                if finish { cont.resume(returning: (result, e)) }
            }
            query.includeSample = true // annars är sample nil och källan okänd
            store.execute(query)
        }
    }

    /// GPS-punkter för passet + ev. felmeddelande från HealthKit (gäller just det här anropet).
    private func routeLocations(_ w: HKWorkout) async -> ([CLLocation], String?) {
        let err = Box<String?>(nil)
        let routes: [HKWorkoutRoute] = await withCheckedContinuation { cont in
            let q = HKSampleQuery(sampleType: HKSeriesType.workoutRoute(), predicate: HKQuery.predicateForObjects(from: w),
                                  limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, samples, error in
                if let error { err.value = error.localizedDescription }
                cont.resume(returning: (samples as? [HKWorkoutRoute]) ?? [])
            }
            store.execute(q)
        }
        var all: [CLLocation] = []
        for route in routes {
            let locs: [CLLocation] = await withCheckedContinuation { cont in
                let box = Box<[CLLocation]>([])
                let resumed = Box(false)
                let q = HKWorkoutRouteQuery(route: route) { _, locations, done, error in
                    box.lock.lock()
                    if let locations { box.value.append(contentsOf: locations) }
                    if let error { err.value = error.localizedDescription }
                    let finish = (done || error != nil) && !resumed.value
                    if finish { resumed.value = true }
                    let result = box.value
                    box.lock.unlock()
                    if finish { cont.resume(returning: result) }
                }
                store.execute(q)
            }
            all.append(contentsOf: locs)
        }
        return (all.sorted { $0.timestamp < $1.timestamp }, err.value)
    }
}

private func eventName(_ t: HKWorkoutEventType) -> String {
    switch t {
    case .pause: return "pause"
    case .resume: return "resume"
    case .lap: return "lap"
    case .marker: return "marker"
    case .motionPaused: return "motionPaused"
    case .motionResumed: return "motionResumed"
    case .segment: return "segment"
    case .pauseOrResumeRequest: return "pauseOrResumeRequest"
    @unknown default: return "event_\(t.rawValue)"
    }
}

func activityLabel(_ t: HKWorkoutActivityType) -> String { activityName(t) }
