import Foundation

// The same snapshot JSON the app works from (mobile/src/shared/model.ts). The app
// writes the latest one into the App Group; until it has, the widget shows the
// bundled sample so the gallery preview is never blank.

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
    var denied: Int
    var bypass: Int
    var budgetHits: Int
    var gatewaysDown: Int
    var gatewaysTotal: Int
}

struct TrafficAlert: Codable {
    var id: String
    var at: Date?
    var minutesAgo: Int?
    var title: String
    var agent: String
    var namespace: String
    var resolved: Bool?

    func time(from now: Date) -> Date {
        at ?? now.addingTimeInterval(-Double(minutesAgo ?? 0) * 60)
    }
}

struct TrafficSnapshot: Codable {
    var health: Health
    var reason: String
    var short: String?
    var counts: Counts
    var alerts: [TrafficAlert]

    var lastAlert: TrafficAlert? { alerts.first { $0.resolved != true } ?? alerts.first }
    var brief: String { short ?? reason }
    var problems: Int { counts.denied + counts.bypass + counts.budgetHits + counts.gatewaysDown }

    static let appGroup = "group.com.example.agenttraffic"
    static let key = "snapshot"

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
            counts: Counts(denied: 0, bypass: 0, budgetHits: 0, gatewaysDown: 0, gatewaysTotal: 2), alerts: [])
    }

    /// What the app last wrote, or nil before the first write.
    static func stored() -> TrafficSnapshot? {
        guard let json = UserDefaults(suiteName: appGroup)?.string(forKey: key),
              let data = json.data(using: .utf8) else { return nil }
        return try? decoder().decode(TrafficSnapshot.self, from: data)
    }
}
