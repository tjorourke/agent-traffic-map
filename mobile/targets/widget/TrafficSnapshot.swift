import Foundation

// What the widget draws. It decodes two shapes with the same fields: the
// snapshot the app leaves in the App Group (mobile/src/shared/model.ts, where the
// overall state is `health`) and the server's own GET /api/status reply (where it
// is `state`), because the widget also asks the server itself on its timeline.

enum Health: String, Codable {
    case healthy, warning, incident

    var label: String {
        switch self {
        case .healthy: return "All healthy"
        case .warning: return "Warning"
        case .incident: return "Incident"
        }
    }

    var symbol: String {
        switch self {
        case .healthy: return "checkmark.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .incident: return "xmark.octagon.fill"
        }
    }
}

struct Counts: Codable {
    var denied = 0
    var bypass = 0
    var budgetHits = 0
    var gatewaysDown = 0
    var gatewaysTotal = 0

    init(denied: Int = 0, bypass: Int = 0, budgetHits: Int = 0, gatewaysDown: Int = 0, gatewaysTotal: Int = 0) {
        self.denied = denied; self.bypass = bypass; self.budgetHits = budgetHits
        self.gatewaysDown = gatewaysDown; self.gatewaysTotal = gatewaysTotal
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func n(_ k: CodingKeys) -> Int { max(0, (try? c.decode(Int.self, forKey: k)) ?? 0) }
        denied = n(.denied); bypass = n(.bypass); budgetHits = n(.budgetHits)
        gatewaysDown = n(.gatewaysDown); gatewaysTotal = n(.gatewaysTotal)
    }
}

struct TrafficAlert: Codable {
    var id: String
    var at: Date?
    var minutesAgo: Int?
    var title: String
    var agent: String?
    var gateway: String?
    var namespace: String?
    var kind: String?
    var severity: String?
    var resolved: Bool?

    func time(from now: Date) -> Date {
        at ?? now.addingTimeInterval(-Double(minutesAgo ?? 0) * 60)
    }

    /// Who it is about: the agent, or the gateway when no agent is involved.
    var subject: String {
        [agent, gateway].compactMap { $0 }.first { !$0.isEmpty } ?? ""
    }
}

struct TrafficSnapshot: Codable {
    var health: Health
    var reason: String
    var short: String?
    var counts: Counts
    var alerts: [TrafficAlert]

    /// The open alert that explains the state: an incident before a warning, the newest of each.
    var lastAlert: TrafficAlert? {
        alerts.first { $0.resolved != true && $0.severity == "incident" } ?? alerts.first { $0.resolved != true } ?? alerts.first
    }
    var brief: String { (short?.isEmpty == false ? short : nil) ?? reason }
    var problems: Int { counts.denied + counts.bypass + counts.budgetHits + counts.gatewaysDown }

    enum CodingKeys: String, CodingKey { case health, state, reason, short, counts, alerts }

    init(health: Health, reason: String, short: String?, counts: Counts, alerts: [TrafficAlert]) {
        self.health = health; self.reason = reason; self.short = short; self.counts = counts; self.alerts = alerts
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // No recognisable state is an error, never "healthy": a wrong address must not draw a green tick.
        if let h = try c.decodeIfPresent(Health.self, forKey: .health) {
            health = h
        } else {
            health = try c.decode(Health.self, forKey: .state)
        }
        reason = (try? c.decode(String.self, forKey: .reason)) ?? ""
        short = try? c.decode(String.self, forKey: .short)
        counts = (try? c.decode(Counts.self, forKey: .counts)) ?? Counts()
        // The server also logs each change of overall state. The alert that caused it is in the list too.
        alerts = ((try? c.decode([TrafficAlert].self, forKey: .alerts)) ?? []).filter { $0.kind != "state" }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(health, forKey: .health)
        try c.encode(reason, forKey: .reason)
        try c.encodeIfPresent(short, forKey: .short)
        try c.encode(counts, forKey: .counts)
        try c.encode(alerts, forKey: .alerts)
    }

    static func decoder() -> JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { dec in
            let s = try dec.singleValueContainer().decode(String.self)
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = f.date(from: s) { return date }
            f.formatOptions = [.withInternetDateTime]
            return f.date(from: s) ?? Date()
        }
        return d
    }

    static func samples(_ data: Data) -> [String: TrafficSnapshot] {
        (try? decoder().decode([String: TrafficSnapshot].self, from: data)) ?? [:]
    }

    static func bundledSample(_ name: String = "healthy") -> TrafficSnapshot {
        if let url = Bundle.main.url(forResource: "samples", withExtension: "json"),
           let data = try? Data(contentsOf: url),
           let s = samples(data)[name] {
            return s
        }
        return TrafficSnapshot(
            health: .healthy, reason: "All traffic is going through the gateway", short: "All traffic via the gateway",
            counts: Counts(gatewaysTotal: 2), alerts: [])
    }
}

/// The App Group the app and the widget share. Always `group.<the app's bundle id>`,
/// worked out here so that changing the bundle id needs no edit to this file.
enum TrafficGroup {
    static let snapshotKey = "snapshot"
    static let serverKey = "serverUrl"
    static let tokenKey = "token"
    static let demoKey = "demoTimeline"

    static var name: String {
        var id = Bundle.main.bundleIdentifier ?? ""
        // The widget's own id is the app's with one more part on the end.
        if Bundle.main.bundleURL.pathExtension == "appex", let dot = id.lastIndex(of: ".") {
            id = String(id[..<dot])
        }
        return "group." + id
    }

    static var defaults: UserDefaults? { UserDefaults(suiteName: name) }

    /// What the app or the widget last stored, or nil before the first write.
    static func stored() -> TrafficSnapshot? {
        guard let json = defaults?.string(forKey: snapshotKey), let data = json.data(using: .utf8) else { return nil }
        return try? TrafficSnapshot.decoder().decode(TrafficSnapshot.self, from: data)
    }

    static func store(_ s: TrafficSnapshot) {
        guard let data = try? JSONEncoder.iso().encode(s), let json = String(data: data, encoding: .utf8) else { return }
        defaults?.set(json, forKey: snapshotKey)
    }

    /// The finance demo, while the app is playing it: the rest of the story, so the widget keeps time on its own.
    static func demo(now: Date = Date()) -> DemoTimeline? {
        guard let json = defaults?.string(forKey: demoKey), let data = json.data(using: .utf8) else { return nil }
        return DemoTimeline.decode(data, now: now)
    }

    /// Where to ask, or nil in sample mode or before the app has been connected.
    static func connection() -> (server: String, token: String)? {
        guard let server = defaults?.string(forKey: serverKey), !server.isEmpty,
              let token = defaults?.string(forKey: tokenKey), !token.isEmpty else { return nil }
        return (server, token)
    }
}

/// What the app leaves while its finance demo plays (mobile/src/shared/demo.ts, demoPlan):
/// each state the story still has to show and when, and when to stop showing it.
struct DemoTimeline: Codable {
    struct Entry: Codable {
        var at: Date
        var snapshot: TrafficSnapshot
    }

    var entries: [Entry]
    var until: Date

    /// Nil once `until` has passed, so a demo the app never stopped cannot stay on the widget.
    static func decode(_ data: Data, now: Date) -> DemoTimeline? {
        guard let t = try? TrafficSnapshot.decoder().decode(DemoTimeline.self, from: data),
              !t.entries.isEmpty, t.until > now else { return nil }
        return t
    }

    /// The state showing at `now`, dated `now`, then each one still to come.
    func upcoming(from now: Date) -> [Entry] {
        let sorted = entries.sorted { $0.at < $1.at }
        let current = sorted.last { $0.at <= now } ?? sorted[0]
        return [Entry(at: now, snapshot: current.snapshot)] + sorted.filter { $0.at > now }
    }
}

extension JSONEncoder {
    static func iso() -> JSONEncoder {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }
}

enum TrafficFetchError: Error { case badAddress, refused(Int), notStatus }

enum TrafficFetcher {
    /// GET /api/status with the bearer token. The same call the app makes.
    static func fetch(server: String, token: String, session: URLSession = .shared) async throws -> TrafficSnapshot {
        guard let url = URL(string: server.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")) + "/api/status?alerts=5") else {
            throw TrafficFetchError.badAddress
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: req)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(code) else { throw TrafficFetchError.refused(code) }
        guard let s = try? TrafficSnapshot.decoder().decode(TrafficSnapshot.self, from: data) else { throw TrafficFetchError.notStatus }
        return s
    }

    /// The freshest thing there is to show: the server's answer when connected and
    /// reachable, else what was last stored, else the bundled sample.
    static func latest() async -> TrafficSnapshot {
        if let c = TrafficGroup.connection(), let s = try? await fetch(server: c.server, token: c.token) {
            TrafficGroup.store(s)
            return s
        }
        return TrafficGroup.stored() ?? .bundledSample()
    }
}
