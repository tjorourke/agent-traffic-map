# Agent Traffic, phone app and widgets

One React Native (Expo, TypeScript) codebase for iPhone and Android, plus Home Screen widgets on each. It reads `GET /api/status` from an Agent Traffic Map server and shows the overall state, the counts behind it, live traffic and the latest alerts. It raises a local notification when a background refresh finds a new incident or warning.

## Connect it to a server

**With a QR code.** Sign in to the web app, open the account menu (your name, top right) and choose **Connect a phone**. In the phone app, open Settings and press **Scan QR code**, or point the phone's own camera at the code. The app shows the server's host and asks before it connects. The code holds the server's address and its read-only status token, and the server draws it only for a signed-in session.

**By hand.**

1. Get the status token. The server's README says where it lives (section "Status for a phone"); on Kubernetes:
   ```sh
   kubectl -n agent-flow-ui get secret agent-flow-ui-status-token -o jsonpath='{.data.token}' | base64 -d
   ```
2. In the app, open Settings, enter the server URL and the token (the **Paste** button beside the token field takes it from the clipboard), and press Connect.

The code is a link, `agenttraffic://connect?url=<server>&token=<token>`, and `agenttraffic:///connect?…` is read the same way. The app always asks before it connects, and always replaces the token together with the address. A server on the device itself (`127.0.0.1`, `localhost`, or `10.0.2.2` from an Android emulator) connects without asking, which is how the test scripts work. The link is never logged.

The token is kept in the Keychain (iOS) or the Keystore-backed secure store (Android). On iOS a copy goes into the App Group so the widget can refresh on its own. Use `https` unless the network is yours: Settings warns when a token would travel over plain `http`.

With no server entered, or with Settings > Data shown set to a sample state, the app and widgets show **sample data** and nothing is fetched. That is the demo mode for App Review. `agenttraffic:///?state=healthy|warning|incident` picks a sample state and `?state=server` goes back to the server.

## Finance demo

**Play finance demo** is on the Status screen whenever the figures are not a server's (nothing connected, or a sample state chosen), and always in Settings. It plays a two and a half minute story on the phone with made-up data and asks no server. The agents, namespaces and gateway are the web app's Finance story.

| At (1x) | Step | State |
| --- | --- | --- |
| 0:00 | Steady traffic through the gateway | green |
| 0:14 | refund-assistant reaches 80% of its token budget | amber |
| 0:28 | It hits 100% and is throttled with 429s | amber |
| 0:42 | Prompt injection on ticket-router blocked by prompt guard | amber |
| 0:56 | fraud-screener tries to send card data out; PII and secret guard blocks it | amber |
| 1:10 | credit-analyst calls a model provider directly, round the gateway | red |
| 1:26 | invoice-triage tries an unapproved host; egress blocked | red |
| 1:40 | A call with the wrong agent identity gets 403 | red |
| 1:56 | Bypass fixed | amber |
| 2:10 | Budget reset, everything closed | green |

A bar with a solid **DEMO** badge stays at the bottom of every screen while it is on, with Play/Pause, Restart, 1x/2x and Stop. Stop brings back what was shown before; nothing about the connection or the chosen sample state is changed. The server is not polled while the demo is on.

Each step raises a local notification whose title starts "Demo ·", if notifications are allowed (Play asks). The notifications and the iOS widget's states are handed to the system for the whole rest of the story when Play is pressed, so they keep time with the app in the background: leave the app to watch a widget go amber, then red, then green. On Android the widgets are redrawn by the app at each step, so they follow only while the app's process is running. If the app is closed mid-story, the iOS widget goes back to real data ten minutes after the last step.

The story is `src/shared/demo.ts` (plain TypeScript, shared by both platforms and tested in `test/demo.test.ts`).

## What refreshes when

| Where | How | How often |
| --- | --- | --- |
| App, open | polls the server | every 15 seconds, on return to the foreground, and on pull to refresh |
| App, closed | `expo-background-task` (WorkManager on Android, BGTaskScheduler on iOS) | about every 15 minutes at best; the system decides, and iOS may wait much longer |
| iOS widget | its own timeline fetch, plus a reload whenever the app has newer data, plus the refresh button on the detail widget | asks for 15 minutes |
| Android widgets | redrawn by the background task and by the app | as above, with the launcher's 30 minute update as a fallback |

There is no push service: no APNs with free Apple signing, and no Firebase on Android. Alerts are local notifications raised by the background refresh, so one can arrive some minutes after the event. At most three are raised per refresh, incidents first, and the first refresh after connecting raises none.

## Bundle identifier

The default id, `app.agenttraffic.mobile`, is only good for a simulator or an emulator. To install on a device, use one of your own:

```sh
APP_BUNDLE_ID=com.yourname.agenttraffic APPLE_TEAM_ID=ABCDE12345 npx expo prebuild --clean
```

To build and install on a connected iPhone (Developer Mode on), which is what was run for the first install:

```sh
cd ios
xcodebuild -workspace AgentTraffic.xcworkspace -scheme AgentTraffic -configuration Release \
  -destination 'id=<device udid>' -derivedDataPath build/dd \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
xcrun devicectl device install app --device <device udid> build/dd/Build/Products/Release-iphoneos/AgentTraffic.app
```

Build against the phone itself, not `generic/platform=iOS`, or the profile will not include it. A personal team signs the App Group, so the widget needs nothing special. It cannot sign Push Notifications, so `app.config.ts` removes the `aps-environment` entitlement that expo-notifications adds; local notifications do not need it.

`app.config.ts` reads both. The iOS App Group is always `group.<id>`; the widget works that out from its own identifier, so nothing else needs editing. `APPLE_TEAM_ID` is the team id shown in Xcode > Settings > Accounts (a free personal team works).

## Layout

| Path | What it is |
| --- | --- |
| `src/shared/` | Status model, the client for `/api/status`, the rules for what to notify, palette, sample data and the finance demo's story (`demo.ts`). Plain TypeScript with no React Native imports, so the web UI can share it. |
| `src/sync.ts`, `src/background.ts`, `src/notify.ts`, `src/storage.ts` | One refresh (fetch, notify, hand to widgets), the periodic task, local notifications, and what is kept on the phone. |
| `src/story.ts` | The finance demo's side effects: schedules its notifications and gives the widgets its timeline. |
| `src/app/` | Screens (Expo Router): status, alerts, alert detail, settings, scan, connect. `+native-intent.tsx` turns a connect link into the Connect screen's route. `notify` and `pin` are helper routes for screenshots. |
| `src/ui/` | Glass cards, the state ring, rolling numbers, the traffic strip, the backdrop, alert rows, the tab bar, the demo bar. |
| `src/widgets/android/` | Android widgets, small and medium, in TypeScript with `react-native-android-widget`. |
| `targets/widget/` | iOS widgets in SwiftUI and WidgetKit, added as a native target by `@bacons/apple-targets`: small, medium, Lock Screen rectangular and circular. |
| `test/` | Tests for the client, the connect link, the state mapping, the notification rules and the finance demo's timeline (`npm test`). |
| `test-ui/` | Screen tests with React Native Testing Library (`npm run test:ui`): the Settings fields can be tapped and typed in, and keep their focus when the window changes width; the demo's Play button and controls. |
| `e2e/` | Maestro flows that tap through Settings, open a connect link, and play the finance demo in a simulator. |
| `scripts/` | Icon, screenshot and render scripts. |

`ios/` and `android/` are generated by `npx expo prebuild` and are not committed.

## Motion

- The state ring breathes slowly when healthy. A warning pulses amber five times and an incident pulses red, harder, nine times, whenever the state changes, a new alert arrives or you pull to refresh; then it rests. The colour morphs between states.
- Numbers roll to their new value. Cards rise in one after another. Alert rows open in place and swipe left for actions. The tab bar's pill slides to the open tab.
- The traffic strip shows the last minute: more calls, more dots, and a red flare at the gateway when calls were refused. With no calls in the last minute nothing moves.
- Haptics mark a change of state, a finished refresh and a tab change.
- With Reduce Motion on, movement becomes a short fade, and nothing pulses or flows. The finance demo still plays: its states, numbers and alerts change in place, and its progress line is drawn, not animated.

Only two things animate without end: the healthy glow, and the traffic strip while there is traffic.

## Run and test

```sh
npm install
npm test             # client, connect link, state mapping and notification rules
npm run test:ui      # the Settings screen, with React Native Testing Library
npm run typecheck

# A server with invented data and no cluster (from the repo root):
MOCK=1 LISTEN=127.0.0.1:18080 DATA_DIR=/tmp/traffic-map-mock go run ./server
# then switch what it reports:
curl -X POST -H "Authorization: Bearer $(cat /tmp/traffic-map-mock/status-token)" \
  'http://127.0.0.1:18080/api/status/mock?scenario=incident'    # healthy | warning | incident

npx expo prebuild

# Android
export ANDROID_HOME=/path/to/android/sdk JAVA_HOME=/path/to/jdk17
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a)
adb install -r android/app/build/outputs/apk/release/app-release.apk
adb shell am start -a android.intent.action.VIEW \
  -d "agenttraffic:///connect?url=http%3A%2F%2F10.0.2.2%3A18080\&token=<token>" app.agenttraffic.mobile

# iOS (needs a working Xcode)
npx expo run:ios
```

To run the background refresh now on Android instead of waiting: `adb shell dumpsys jobscheduler | grep androidx.work.systemjobscheduler` to find the job number, then `adb shell cmd jobscheduler run -f -n androidx.work.systemjobscheduler <package> <number>`.

## Scripts

```sh
swift scripts/make-icon.swift                      # redraw the app icon set
scripts/shots-android.sh <out dir>                 # app, widgets and notification in the emulator (sample data)
scripts/shots-ios.sh <out dir> <udid> <size tag>   # app in the simulator, through Expo Go (sample data)
scripts/render-ios-widgets.sh <out dir>            # iOS widgets for every sample state, rendered off-device
.build/render-widgets live <server> <token> <out dir> <tag>   # iOS widgets from a running server, using the widget's own fetch code
npm run sync-samples                               # after editing src/shared/samples.json
npx tsx scripts/demo-timeline.ts > /tmp/demo.json && .build/render-widgets demo /tmp/demo.json <out dir>   # iOS widgets at each step of the finance demo
```

The iOS widgets are rendered with `ImageRenderer` on macOS from the same Swift files the widget target compiles, because nothing can place a widget on the simulator's Home or Lock Screen unattended.

## Known limits

- iOS background refresh does not run in the simulator, and on a phone iOS chooses when it runs.
- In Expo Go there is no widget and no App Group; the app itself runs normally.
- Android widgets are drawn to a bitmap, so they change in one step with no transition. The iOS widgets use numeric text and symbol transitions between timeline entries.
- On the Android detail widget, a long gateway name on the last line is dropped rather than shortened.
