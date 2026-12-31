// Renders the widget views to PNG at real widget sizes with ImageRenderer, on
// macOS, from the same Swift files the widget target compiles. Used because
// nothing can place a widget on the simulator's Home or Lock Screen unattended.
//
//   render <samples.json> <out dir>              every sample state
//   render live <server url> <token> <out dir> <tag>
//       asks a running server with the widget's own fetch and decode code
//       (TrafficFetcher), then draws what the widget would draw: widgets-live-<tag>.png
//   render demo <timeline.json> <out dir>
//       reads the finance demo's timeline with the widget's own decoder (DemoTimeline)
//       and draws each state the widget will show: widgets-demo-<n>-<state>.png
import AppKit
import SwiftUI

let args = CommandLine.arguments
let live = args.count > 1 && args[1] == "live"
let demo = args.count > 1 && args[1] == "demo"
let samples = live || demo ? [:] : TrafficSnapshot.samples(try! Data(contentsOf: URL(fileURLWithPath: args[1])))
let out = URL(fileURLWithPath: live ? args[4] : demo ? args[3] : args[2])
let now = Date()

// iPhone 17 Pro class (393 to 402pt wide): Apple's published widget sizes.
let small = CGSize(width: 158, height: 158)
let medium = CGSize(width: 338, height: 158)
let rect = CGSize(width: 160, height: 72)
let circle = CGSize(width: 72, height: 72)

@MainActor func save<V: View>(_ view: V, _ name: String) {
    let r = ImageRenderer(content: view)
    r.scale = 3
    guard let cg = r.cgImage else { print("failed \(name)"); return }
    let rep = NSBitmapImageRep(cgImage: cg)
    try! rep.representation(using: .png, properties: [:])!.write(to: out.appendingPathComponent("\(name).png"))
    print("wrote \(name).png")
}

struct Wallpaper: View {
    let scheme: ColorScheme
    var body: some View {
        LinearGradient(colors: scheme == .dark ? [Color(hex: 0x1b2233), Color(hex: 0x0d0f14)] : [Color(hex: 0xcfdcf3), Color(hex: 0xeef0f6)],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// A Home Screen widget as the system frames it: 16pt margins and a continuous 22pt corner.
struct HomeTile<V: View>: View {
    let size: CGSize
    let health: Health
    let content: V
    var body: some View {
        content.padding(16).frame(width: size.width, height: size.height)
            .background(TrafficBackground(health: health))
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}

struct LockScreen: View {
    let snapshot: TrafficSnapshot
    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(hex: 0x2a3350), Color(hex: 0x11131b)], startPoint: .top, endPoint: .bottom)
            VStack(spacing: 2) {
                Text("Thursday 31 December").font(.system(size: 17, weight: .semibold)).opacity(0.9)
                Text("9:41").font(.system(size: 78, weight: .bold, design: .rounded))
                HStack(spacing: 14) {
                    TrafficRectangularView(snapshot: snapshot).frame(width: rect.width, height: rect.height)
                    TrafficCircularView(snapshot: snapshot).frame(width: circle.width, height: circle.height)
                    Spacer()
                }
                .padding(.horizontal, 28).padding(.top, 6)
            }
            .foregroundStyle(.white)
        }
        .frame(width: 393, height: 300)
    }
}

/// The example alert as an iOS banner. Drawn here, not captured: see the summary.
struct Banner: View {
    let snapshot: TrafficSnapshot
    let reason: String
    let scheme: ColorScheme
    var body: some View {
        let a = snapshot.lastAlert!
        ZStack(alignment: .top) {
            Wallpaper(scheme: scheme)
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color(hex: 0x141517)).frame(width: 38, height: 38)
                    .overlay(Image(systemName: "point.3.connected.trianglepath.dotted").font(.system(size: 17, weight: .bold)).foregroundStyle(Color(hex: 0xc4a1fd)))
                VStack(alignment: .leading, spacing: 1) {
                    HStack {
                        Text("\(a.title): \(a.subject)").font(.system(size: 15, weight: .semibold)).lineLimit(1)
                        Spacer()
                        Text("now").font(.system(size: 13)).opacity(0.55)
                    }
                    Text("\(a.namespace ?? "") · none (direct egress)").font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    Text(reason).font(.system(size: 15)).lineLimit(3).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
            .foregroundStyle(scheme == .dark ? Color.white : Color(hex: 0x14151c))
            .background(scheme == .dark ? Color(hex: 0x2a2c31).opacity(0.94) : Color.white.opacity(0.9))
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal, 10).padding(.top, 16)
        }
        .frame(width: 393, height: 190)
    }
}

@MainActor func run() {
    if let s = samples["incident"] {
        let reason = "invoice-analyst called the model provider directly, so no JWT check, tool rule, prompt guard or budget applied to those calls."
        save(Banner(snapshot: s, reason: reason, scheme: .light), "notification-banner-light-STATIC")
        save(Banner(snapshot: s, reason: reason, scheme: .dark), "notification-banner-dark-STATIC")
    }
    for name in ["healthy", "warning", "incident"] {
        guard let s = samples[name] else { continue }
        for scheme in [ColorScheme.light, .dark] {
            let tag = "\(name)-\(scheme == .dark ? "dark" : "light")"
            let home = VStack(spacing: 22) {
                HStack(spacing: 22) {
                    HomeTile(size: small, health: s.health, content: TrafficSmallView(snapshot: s))
                    Spacer()
                }
                HomeTile(size: medium, health: s.health, content: TrafficMediumView(snapshot: s, now: now))
            }
            .padding(27).frame(width: 393).background(Wallpaper(scheme: scheme)).environment(\.colorScheme, scheme)
            save(home, "widgets-home-\(tag)")
            save(HomeTile(size: small, health: s.health, content: TrafficSmallView(snapshot: s)).environment(\.colorScheme, scheme), "widget-small-\(tag)")
            save(HomeTile(size: medium, health: s.health, content: TrafficMediumView(snapshot: s, now: now)).environment(\.colorScheme, scheme), "widget-medium-\(tag)")
        }
        save(LockScreen(snapshot: s).environment(\.colorScheme, .dark), "widgets-lock-\(name)")
    }
}

@MainActor func runLive() async {
    do {
        let s = try await TrafficFetcher.fetch(server: args[2], token: args[3])
        print("fetched: \(s.health.rawValue), \(s.problems) open problems, \(s.alerts.count) alerts")
        for scheme in [ColorScheme.light, .dark] {
            let home = VStack(spacing: 22) {
                HStack(spacing: 22) {
                    HomeTile(size: small, health: s.health, content: TrafficSmallView(snapshot: s))
                    Spacer()
                }
                HomeTile(size: medium, health: s.health, content: TrafficMediumView(snapshot: s, now: now))
            }
            .padding(27).frame(width: 393).background(Wallpaper(scheme: scheme)).environment(\.colorScheme, scheme)
            save(home, "widgets-live-\(args[5])-\(scheme == .dark ? "dark" : "light")")
        }
        save(LockScreen(snapshot: s).environment(\.colorScheme, .dark), "widgets-live-lock-\(args[5])")
    } catch {
        print("fetch failed: \(error)")
        exit(1)
    }
}

@MainActor func runDemo() {
    // Read as the widget would at the moment the story starts.
    let data = try! Data(contentsOf: URL(fileURLWithPath: args[2]))
    guard let first = (try? TrafficSnapshot.decoder().decode(DemoTimeline.self, from: data))?.entries.map(\.at).min(),
          let timeline = DemoTimeline.decode(data, now: first) else {
        print("not a demo timeline")
        exit(1)
    }
    let entries = timeline.upcoming(from: first)
    print("decoded \(entries.count) entries, shown until \(timeline.until)")
    for (i, e) in entries.enumerated() {
        let s = e.snapshot
        print("  +\(Int(e.at.timeIntervalSince(first)))s \(s.health.rawValue): \(s.brief)")
        let home = VStack(spacing: 22) {
            HStack(spacing: 22) {
                HomeTile(size: small, health: s.health, content: TrafficSmallView(snapshot: s))
                Spacer()
            }
            HomeTile(size: medium, health: s.health, content: TrafficMediumView(snapshot: s, now: e.at))
        }
        .padding(27).frame(width: 393).background(Wallpaper(scheme: .light)).environment(\.colorScheme, .light)
        save(home, "widgets-demo-\(i)-\(s.health.rawValue)")
    }
}

@main struct Render {
    @MainActor static func main() async {
        if live { await runLive() } else if demo { runDemo() } else { run() }
    }
}
