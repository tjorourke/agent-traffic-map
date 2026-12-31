import AppIntents
import SwiftUI
import WidgetKit

struct TrafficEntry: TimelineEntry {
    let date: Date
    let snapshot: TrafficSnapshot
}

/// How long one answer is shown before the widget asks again. The system treats it as a request, not a promise.
let refreshEvery: TimeInterval = 15 * 60

struct TrafficProvider: TimelineProvider {
    func placeholder(in context: Context) -> TrafficEntry {
        TrafficEntry(date: Date(), snapshot: .bundledSample())
    }

    func getSnapshot(in context: Context, completion: @escaping (TrafficEntry) -> Void) {
        // The gallery wants an answer at once, so it gets what is already known.
        let now = Date()
        let demo = TrafficGroup.demo(now: now)?.upcoming(from: now).first?.snapshot
        completion(TrafficEntry(date: now, snapshot: demo ?? TrafficGroup.stored() ?? .bundledSample()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TrafficEntry>) -> Void) {
        // The app's finance demo: its remaining steps become the timeline, so the widget
        // changes state on time with the app in the background and no server asked.
        let now = Date()
        if let demo = TrafficGroup.demo(now: now) {
            let entries = demo.upcoming(from: now).map { TrafficEntry(date: $0.at, snapshot: $0.snapshot) }
            completion(Timeline(entries: entries, policy: .after(demo.until)))
            return
        }
        Task {
            // The widget asks the server itself, so it stays current when the app has not been opened.
            // The app also reloads it whenever it has a newer snapshot.
            let entry = TrafficEntry(date: Date(), snapshot: await TrafficFetcher.latest())
            completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(refreshEvery))))
        }
    }
}

/// The refresh button on the detail widget. WidgetKit reloads the timeline when it returns.
struct RefreshTrafficIntent: AppIntent {
    static var title: LocalizedStringResource = "Refresh kagent Traffic"
    static var description = IntentDescription("Asks the server for the current status.")

    func perform() async throws -> some IntentResult {
        _ = await TrafficFetcher.latest()
        return .result()
    }
}

struct RefreshButton: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        Button(intent: RefreshTrafficIntent()) {
            Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .bold))
                .foregroundStyle(TrafficPalette.of(scheme).muted)
                .frame(width: 22, height: 22)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Refresh")
    }
}

struct TrafficWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TrafficEntry

    var body: some View {
        switch family {
        case .systemMedium:
            TrafficMediumView(snapshot: entry.snapshot, now: entry.date, accessory: AnyView(RefreshButton()))
                .containerBackground(for: .widget) { TrafficBackground(health: entry.snapshot.health) }
        case .accessoryRectangular:
            TrafficRectangularView(snapshot: entry.snapshot).containerBackground(for: .widget) { Color.clear }
        case .accessoryCircular:
            TrafficCircularView(snapshot: entry.snapshot).containerBackground(for: .widget) { Color.clear }
        default:
            TrafficSmallView(snapshot: entry.snapshot)
                .containerBackground(for: .widget) { TrafficBackground(health: entry.snapshot.health) }
        }
    }
}

struct TrafficWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TrafficWidget", provider: TrafficProvider()) { entry in
            TrafficWidgetView(entry: entry).widgetURL(URL(string: "agenttraffic://"))
        }
        .configurationDisplayName("kagent Traffic")
        .description("Overall state, what was denied or bypassed, and the last alert.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
    }
}

@main
struct TrafficWidgets: WidgetBundle {
    var body: some Widget {
        TrafficWidget()
    }
}
