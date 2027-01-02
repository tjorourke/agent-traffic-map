// Alerts are local notifications: with free Apple signing there is no push, and
// Android has no Firebase set up, so the phone raises them itself when a refresh
// finds something new.
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { demoNotices, type DemoNotice } from './shared/demo'
import type { Alert } from './shared/model'
import { toolNames, type PendingApproval } from './shared/approvals'

export const ALERT_CHANNEL = 'traffic-alerts'

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
})

/** Asks once. Called from a screen, never from the background, where a prompt could not be shown. */
export async function allowNotifications(): Promise<boolean> {
  const now = await Notifications.getPermissionsAsync()
  if (now.granted) return true
  if (!now.canAskAgain) return false
  return (await Notifications.requestPermissionsAsync()).granted
}

async function channel() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, {
      name: 'Traffic alerts',
      importance: Notifications.AndroidImportance.HIGH,
    })
  }
}

export async function raiseAlert(a: Alert, delaySeconds = 0): Promise<boolean> {
  await channel()
  if (!(await Notifications.getPermissionsAsync()).granted) return false
  const where = [a.namespace, a.gateway].filter(Boolean).join(' · ')
  await Notifications.scheduleNotificationAsync({
    // One notification per alert: raising the same one again replaces it.
    identifier: `alert-${a.id}`,
    content: {
      title: a.agent ? `${a.title}: ${a.agent}` : a.title,
      // Android has no subtitle line: it squeezes one into the header and cuts the title short.
      ...(Platform.OS === 'ios' && where ? { subtitle: where } : {}),
      body: a.reason,
      data: { url: `agenttraffic:///alert/${encodeURIComponent(a.id)}` },
    },
    trigger: delaySeconds > 0
      ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: delaySeconds, channelId: ALERT_CHANNEL }
      : Platform.OS === 'android' ? { channelId: ALERT_CHANNEL } : null,
  })
  return true
}

/**
 * One step of the finance demo, handed to the system to raise in `inSeconds`.
 * The system raises it, not a timer in the app, so the story's alerts keep
 * arriving while the app is in the background and someone is looking at a widget.
 */
export async function scheduleDemoNotice(n: DemoNotice, inSeconds: number): Promise<boolean> {
  await channel()
  if (!(await Notifications.getPermissionsAsync()).granted) return false
  await Notifications.scheduleNotificationAsync({
    identifier: n.id,
    content: {
      title: n.title,
      ...(Platform.OS === 'ios' ? { subtitle: n.subtitle } : {}),
      body: n.body,
      data: { url: n.alertId ? `agenttraffic:///alert/${encodeURIComponent(n.alertId)}` : 'agenttraffic:///' },
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: Math.max(1, Math.round(inSeconds)), channelId: ALERT_CHANNEL },
  })
  return true
}

/** Takes back the demo's notifications that have not been raised yet and, when the demo is stopped, the ones that have. */
export async function cancelDemoNotices(alsoShown: boolean) {
  for (const n of demoNotices()) {
    await Notifications.cancelScheduledNotificationAsync(n.id).catch(() => {})
    if (alsoShown) await Notifications.dismissNotificationAsync(n.id).catch(() => {})
  }
}

/** A kagent agent has paused on a tool that needs approval. Tapping it opens that approval. */
export async function raiseApproval(p: PendingApproval): Promise<boolean> {
  await channel()
  if (!(await Notifications.getPermissionsAsync()).granted) return false
  await Notifications.scheduleNotificationAsync({
    identifier: `approval-${p.id}`,
    content: {
      title: `Approval needed: ${toolNames(p)}`,
      ...(Platform.OS === 'ios' ? { subtitle: p.agentRef } : {}),
      body: p.hint || `${p.agentRef} is waiting for you to approve or reject ${toolNames(p)}.`,
      data: { url: `agenttraffic:///approval/${encodeURIComponent(p.id)}` },
    },
    trigger: Platform.OS === 'android' ? { channelId: ALERT_CHANNEL } : null,
  })
  return true
}

/** A connector grant has expired or cannot be refreshed. Tapping it opens the consent page in Safari. */
export async function raiseReconnect(n: { id: string; title: string; consentUrl: string }): Promise<boolean> {
  await channel()
  if (!(await Notifications.getPermissionsAsync()).granted) return false
  await Notifications.scheduleNotificationAsync({
    identifier: 'reconnect-' + n.id,
    content: {
      title: n.title,
      body: 'Opens the connectors page so you can sign in and consent.',
      data: { url: n.consentUrl },
    },
    trigger: Platform.OS === 'android' ? { channelId: ALERT_CHANNEL } : null,
  })
  return true
}
