import type { ExpoConfig } from 'expo/config'
import { withEntitlementsPlist, withStringsXml, type ConfigPlugin } from 'expo/config-plugins'

// expo-notifications always asks for the Push Notifications capability, which a
// free personal team cannot sign. The app only raises local notifications, which
// need no entitlement, so the request is dropped. It wraps the whole config
// (rather than sitting in `plugins`) so that it runs after expo-notifications.
const withoutPush: ConfigPlugin = (config) =>
  withEntitlementsPlist(config, (c) => {
    delete c.modResults['aps-environment']
    return c
  })

// The app's full name, and the shorter one that fits under its icon on a Home Screen.
const NAME = 'kagent Traffic Flow'
const LABEL = 'kagent Traffic'

// Android takes its launcher label from the app's name. This gives it the short one.
const withLabel: ConfigPlugin = (config) =>
  withStringsXml(config, (c) => {
    const strings = c.modResults.resources.string ?? []
    const name = strings.find((x) => x.$.name === 'app_name')
    if (name) name._ = LABEL
    else strings.push({ $: { name: 'app_name' }, _: LABEL })
    c.modResults.resources.string = strings
    return c
  })

// The icon set is drawn from assets/icon/source.svg by scripts/make-icon.mjs.

// The identifier the app is installed and signed under. Apple and Google both
// want one that belongs to you, so set APP_BUNDLE_ID before `expo prebuild`:
//
//   APP_BUNDLE_ID=com.yourname.agenttraffic APPLE_TEAM_ID=ABCDE12345 npx expo prebuild
//
// The iOS App Group the app shares with its widgets is always `group.<id>`, and
// the widget works that out from its own identifier, so nothing else needs editing.
// The default below is only good for a simulator or an emulator.
const id = process.env.APP_BUNDLE_ID ?? 'app.agenttraffic.mobile'
if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(id)) {
  throw new Error(`APP_BUNDLE_ID "${id}" must be lower-case words joined by dots, each starting with a letter (Android allows nothing else).`)
}

const config: ExpoConfig = {
  name: NAME,
  // The slug, the scheme and the identifiers keep the app's first name, so an installed copy and its saved connection carry over.
  slug: 'agent-traffic',
  scheme: 'agenttraffic',
  version: '0.3.0',
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  ios: {
    supportsTablet: true,
    bundleIdentifier: id,
    icon: { light: './assets/icon.png', dark: './assets/icon-dark.png', tinted: './assets/icon-tinted.png' },
    // Free signing: the personal team id from Xcode > Settings > Accounts.
    appleTeamId: process.env.APPLE_TEAM_ID,
    entitlements: { 'com.apple.security.application-groups': [`group.${id}`] },
    infoPlist: {
      CFBundleDisplayName: LABEL,
      UIBackgroundModes: ['fetch', 'processing'],
      // A server on this device or the local network may be plain http. Anything else must be https.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: id,
    adaptiveIcon: {
      backgroundColor: '#7b33ea',
      backgroundImage: './assets/android-icon-background.png',
      foregroundImage: './assets/android-icon-foreground.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    permissions: ['POST_NOTIFICATIONS'],
  },
  web: { favicon: './assets/favicon.png' },
  plugins: [
    'expo-router',
    'expo-font',
    'expo-secure-store',
    'expo-background-task',
    [
      'expo-splash-screen',
      { image: './assets/splash-icon.png', imageWidth: 132, resizeMode: 'contain', backgroundColor: '#f7f8fa', dark: { image: './assets/splash-icon.png', backgroundColor: '#141517' } },
    ],
    ['expo-notifications', { color: '#7b33ea' }],
    ['expo-local-authentication', { faceIDPermission: `${LABEL} uses Face ID to confirm an approval.` }],
    [
      'expo-camera',
      {
        // Only to scan the QR code the web app shows under "Connect a phone". Nothing is recorded.
        cameraPermission: `${LABEL} uses the camera to scan the QR code that connects it to your server.`,
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      'react-native-android-widget',
      {
        fonts: [
          './node_modules/@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf',
          './node_modules/@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf',
          './node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf',
        ],
        widgets: [
          {
            name: 'TrafficSmall',
            label: LABEL,
            description: 'Overall state and the reason for it',
            minWidth: '110dp', minHeight: '110dp', targetCellWidth: 2, targetCellHeight: 2,
            resizeMode: 'none',
            // The background task refreshes about every 15 minutes. This is the launcher's own, slower fallback.
            updatePeriodMillis: 1800000,
          },
          {
            name: 'TrafficMedium',
            label: `${LABEL}, detail`,
            description: 'State, denied, bypass, budget hits, gateways down and the last alert',
            minWidth: '250dp', minHeight: '110dp', targetCellWidth: 4, targetCellHeight: 2,
            resizeMode: 'horizontal',
            updatePeriodMillis: 1800000,
          },
        ],
      },
    ],
    '@bacons/apple-targets',
    [
      'expo-build-properties',
      {
        ios: { deploymentTarget: '17.0' },
        // Lets the app read a self-hosted server over plain http. Settings warns when a token would travel that way.
        android: { usesCleartextTraffic: true },
      },
    ],
  ],
  experiments: { typedRoutes: false },
}

export default withLabel(withoutPush(config))
