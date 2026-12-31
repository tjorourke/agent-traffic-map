// The one place the app hands things to the Home Screen widgets.
//
// iOS: the widget is a separate process. It reads the App Group, where the app
// leaves the latest snapshot and (so the widget can refresh on its own
// timeline) the server address and token. The Keychain copy stays the app's.
// Android: the widgets are drawn by this app's own JavaScript, so they read the
// same storage the app does and only need telling to redraw.
import AsyncStorage from '@react-native-async-storage/async-storage'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { baseUrl } from '../shared/client'
import type { Snapshot } from '../shared/model'
import type { Settings } from '../storage'

export const WIDGET_SNAPSHOT_KEY = 'widget-snapshot'
/** Always `group.<bundle id>`, the same rule the widget's Swift follows. */
export const IOS_APP_GROUP = `group.${Constants.expoConfig?.ios?.bundleIdentifier ?? 'app.agenttraffic.mobile'}`

async function group() {
  const { ExtensionStorage } = await import('@bacons/apple-targets')
  return { store: new ExtensionStorage(IOS_APP_GROUP), reload: () => ExtensionStorage.reloadWidget() }
}

export async function publishToWidgets(snapshot: Snapshot) {
  try {
    if (Platform.OS === 'android') {
      await AsyncStorage.setItem(WIDGET_SNAPSHOT_KEY, JSON.stringify(snapshot))
      const { refreshAndroidWidgets } = await import('./android/refresh')
      await refreshAndroidWidgets(snapshot)
    } else if (Platform.OS === 'ios') {
      const g = await group()
      g.store.set('snapshot', JSON.stringify(snapshot))
      g.reload()
    }
  } catch {
    // No widget support in this build (Expo Go), or no widget placed. Nothing to tell.
  }
}

/** Tells the iOS widget where to fetch from, or (in sample mode) not to. */
export async function publishConnection(s: Settings, sample: boolean) {
  if (Platform.OS !== 'ios') return
  try {
    const g = await group()
    g.store.set('serverUrl', sample ? '' : baseUrl(s.serverUrl))
    g.store.set('token', sample ? '' : s.token.trim())
    g.reload()
  } catch {
    // As above.
  }
}
