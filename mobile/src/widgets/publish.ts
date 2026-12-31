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
import { forWidget, type Snapshot } from '../shared/model'
import type { Settings } from '../storage'

export const WIDGET_SNAPSHOT_KEY = 'widget-snapshot'
/** Always `group.<bundle id>`, the same rule the widget's Swift follows. */
export const IOS_APP_GROUP = `group.${Constants.expoConfig?.ios?.bundleIdentifier ?? 'app.agenttraffic.mobile'}`

async function group() {
  const { ExtensionStorage } = await import('@bacons/apple-targets')
  return { store: new ExtensionStorage(IOS_APP_GROUP), reload: () => ExtensionStorage.reloadWidget() }
}

export async function publishToWidgets(full: Snapshot) {
  const snapshot = forWidget(full)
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

/** What the widget shows for the rest of the finance demo: see demoPlan. */
export interface DemoTimeline {
  entries: { at: string; snapshot: Snapshot }[]
  until: string
}

/**
 * The finance demo on the widgets. iOS is given the whole rest of the story as
 * a timeline, under its own key, so the widget changes state on time with the
 * app in the background and the real snapshot is left alone. Android's widgets
 * are drawn by the app, so they are redrawn with the current step.
 */
export async function publishDemoToWidgets(plan: DemoTimeline) {
  const t: DemoTimeline = { ...plan, entries: plan.entries.map((e) => ({ ...e, snapshot: forWidget(e.snapshot) })) }
  try {
    if (Platform.OS === 'android') {
      const { refreshAndroidWidgets } = await import('./android/refresh')
      if (t.entries[0]) await refreshAndroidWidgets(t.entries[0].snapshot)
    } else if (Platform.OS === 'ios') {
      const g = await group()
      g.store.set('demoTimeline', JSON.stringify(t))
      g.reload()
    }
  } catch {
    // As above.
  }
}

/** The demo moved on a step while the app is open. iOS already has the timeline and only needs a nudge. */
export async function publishDemoStep(snapshot: Snapshot) {
  try {
    if (Platform.OS === 'android') {
      const { refreshAndroidWidgets } = await import('./android/refresh')
      await refreshAndroidWidgets(snapshot)
    } else if (Platform.OS === 'ios') {
      (await group()).reload()
    }
  } catch {
    // As above.
  }
}

/** The demo is over: the iOS widget goes back to the real snapshot. */
export async function clearDemoFromWidgets() {
  if (Platform.OS !== 'ios') return
  try {
    const g = await group()
    g.store.remove('demoTimeline')
    g.reload()
  } catch {
    // As above.
  }
}
