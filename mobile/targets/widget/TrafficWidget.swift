import SwiftUI
import WidgetKit

struct TrafficEntry: TimelineEntry {
    let date: Date
    let snapshot: TrafficSnapshot
}

struct TrafficProvider: TimelineProvider {
    func placeholder(in context: Context) -> TrafficEntry {
        TrafficEntry(date: Date(), snapshot: .bundledSample())
    }

    func getSnapshot(in context: Context, completion: @escaping (TrafficEntry) -> Void) {
        completion(TrafficEntry(date: Date(), snapshot: TrafficSnapshot.stored() ?? .bundledSample()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TrafficEntry>) -> Void) {
        let entry = TrafficEntry(date: Date(), snapshot: TrafficSnapshot.stored() ?? .bundledSample())
        // The app reloads the widget whenever it writes a new snapshot. This is the fallback.
        completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60))))
    }
}

struct TrafficWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TrafficEntry

    var body: some View {
        switch family {
        case .systemMedium:
            TrafficMediumView(snapshot: entry.snapshot, now: entry.date)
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
        .configurationDisplayName("Agent Traffic")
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
