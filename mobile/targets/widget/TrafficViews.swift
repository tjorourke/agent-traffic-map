import SwiftUI

// Plain SwiftUI, no WidgetKit, so the same views render in the widget and in
// scripts/render-ios-widgets.sh. Colours are the web app's Solo skin.

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255,
                  blue: Double(hex & 0xff) / 255, opacity: 1)
    }
}

struct TrafficPalette {
    let card, ink, ink2, muted, line, raise, accent: Color
    let allow, warn, block, bandGreen, bandAmber, bandRed: Color

    static let light = TrafficPalette(
        card: Color(hex: 0xffffff), ink: Color(hex: 0x14151c), ink2: Color(hex: 0x2f3440), muted: Color(hex: 0x525a68),
        line: Color(hex: 0xdde1e7), raise: Color(hex: 0xf0f2f5), accent: Color(hex: 0x7b33ea),
        allow: Color(hex: 0x0f7434), warn: Color(hex: 0x9a4000), block: Color(hex: 0xc81e1e),
        bandGreen: Color(hex: 0x22a35a), bandAmber: Color(hex: 0xe59a1c), bandRed: Color(hex: 0xdc4444))

    static let dark = TrafficPalette(
        card: Color(hex: 0x222428), ink: Color(hex: 0xf4f5f6), ink2: Color(hex: 0xd9dce0), muted: Color(hex: 0xaeb3bc),
        line: Color(hex: 0x3b3f46), raise: Color(hex: 0x2e3136), accent: Color(hex: 0xc4a1fd),
        allow: Color(hex: 0x6ccf70), warn: Color(hex: 0xffb357), block: Color(hex: 0xff8a82),
        bandGreen: Color(hex: 0x56b85b), bandAmber: Color(hex: 0xf2a33a), bandRed: Color(hex: 0xee5f5b))

    static func of(_ scheme: ColorScheme) -> TrafficPalette { scheme == .dark ? .dark : .light }

    func ink(_ h: Health) -> Color { h == .healthy ? allow : h == .warning ? warn : block }
    func band(_ h: Health) -> Color { h == .healthy ? bandGreen : h == .warning ? bandAmber : bandRed }
}

/// The widget's own background: the card colour with a faint wash of the state at the top.
struct TrafficBackground: View {
    @Environment(\.colorScheme) private var scheme
    let health: Health

    var body: some View {
        let p = TrafficPalette.of(scheme)
        ZStack {
            p.card
            LinearGradient(colors: [p.band(health).opacity(scheme == .dark ? 0.20 : 0.13), .clear],
                           startPoint: .top, endPoint: .center)
        }
    }
}

struct StateHeader: View {
    @Environment(\.colorScheme) private var scheme
    let health: Health
    var size: CGFloat = 20

    var body: some View {
        let p = TrafficPalette.of(scheme)
        HStack(spacing: 6) {
            Image(systemName: health.symbol).font(.system(size: size, weight: .semibold)).foregroundStyle(p.band(health))
            Text(health.label).font(.system(size: size * 0.85, weight: .bold)).foregroundStyle(p.ink).lineLimit(1)
                .minimumScaleFactor(0.8)
        }
    }
}

struct TrafficSmallView: View {
    @Environment(\.colorScheme) private var scheme
    let snapshot: TrafficSnapshot

    var body: some View {
        let p = TrafficPalette.of(scheme)
        VStack(alignment: .leading, spacing: 0) {
            Text("AGENT TRAFFIC").font(.system(size: 10, weight: .bold)).kerning(0.6).foregroundStyle(p.muted)
            Spacer(minLength: 4)
            Image(systemName: snapshot.health.symbol).font(.system(size: 34, weight: .semibold))
                .foregroundStyle(p.band(snapshot.health))
            Spacer(minLength: 4)
            Text(snapshot.health.label).font(.system(size: 19, weight: .bold)).foregroundStyle(p.ink).lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(snapshot.brief).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink2).lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct CountCell: View {
    @Environment(\.colorScheme) private var scheme
    let label: String
    let value: String
    let alarm: Health?

    var body: some View {
        let p = TrafficPalette.of(scheme)
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.system(size: 20, weight: .bold).monospacedDigit())
                .foregroundStyle(alarm.map { p.ink($0) } ?? p.ink)
            Text(label).font(.system(size: 10, weight: .semibold)).foregroundStyle(p.muted).lineLimit(1)
                .fixedSize()
        }
    }
}

struct TrafficMediumView: View {
    @Environment(\.colorScheme) private var scheme
    let snapshot: TrafficSnapshot
    var now = Date()

    var body: some View {
        let p = TrafficPalette.of(scheme)
        let c = snapshot.counts
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                StateHeader(health: snapshot.health, size: 19)
                Spacer()
                Text("AGENT TRAFFIC").font(.system(size: 10, weight: .bold)).kerning(0.6).foregroundStyle(p.muted)
            }
            Spacer(minLength: 6)
            HStack(spacing: 0) {
                CountCell(label: "Denied", value: "\(c.denied)", alarm: c.denied > 0 ? .warning : nil)
                Spacer(minLength: 4)
                CountCell(label: "Bypass", value: "\(c.bypass)", alarm: c.bypass > 0 ? .incident : nil)
                Spacer(minLength: 4)
                CountCell(label: "Budget hits", value: "\(c.budgetHits)", alarm: c.budgetHits > 0 ? .warning : nil)
                Spacer(minLength: 4)
                CountCell(label: "Gateways down", value: "\(c.gatewaysDown)/\(c.gatewaysTotal)",
                          alarm: c.gatewaysDown > 0 ? .incident : nil)
            }
            Spacer(minLength: 6)
            Rectangle().fill(p.line).frame(height: 1)
            Spacer(minLength: 6)
            if let a = snapshot.lastAlert {
                HStack(spacing: 5) {
                    Text(a.resolved == true ? "Last alert" : "Latest").font(.system(size: 11, weight: .bold))
                        .foregroundStyle(p.muted)
                    Text("\(a.title) · \(a.agent)").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.ink)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(a.time(from: now), style: .time).font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundStyle(p.muted).lineLimit(1)
                }
            } else {
                Text("No alerts yet").font(.system(size: 12, weight: .medium)).foregroundStyle(p.muted)
            }
        }
    }
}

/// Lock Screen, rectangular. The system draws it in one tint, so state is carried
/// by the symbol and the words, never by colour.
struct TrafficRectangularView: View {
    let snapshot: TrafficSnapshot

    var body: some View {
        let c = snapshot.counts
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                Image(systemName: snapshot.health.symbol).font(.system(size: 13, weight: .bold))
                Text(snapshot.health.label).font(.system(size: 14, weight: .bold)).lineLimit(1)
            }
            if snapshot.health == .healthy {
                Text(snapshot.brief).font(.system(size: 12, weight: .medium)).lineLimit(2).opacity(0.85)
            } else {
                Text("\(c.denied) denied · \(c.bypass) bypass").font(.system(size: 12, weight: .semibold)).lineLimit(1)
                Text("\(c.budgetHits) budget · \(c.gatewaysDown) gw down").font(.system(size: 12, weight: .semibold))
                    .lineLimit(1).opacity(0.85)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Lock Screen, circular: the state symbol, with the number of open problems under it.
struct TrafficCircularView: View {
    let snapshot: TrafficSnapshot

    var body: some View {
        ZStack {
            Circle().fill(.white.opacity(0.16))
            VStack(spacing: 0) {
                Image(systemName: snapshot.health.symbol).font(.system(size: snapshot.health == .healthy ? 26 : 20, weight: .bold))
                if snapshot.health != .healthy {
                    Text("\(snapshot.problems)").font(.system(size: 15, weight: .bold).monospacedDigit())
                }
            }
        }
    }
}
