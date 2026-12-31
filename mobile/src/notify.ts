// Alerts are local notifications: with free Apple signing there is no push, and
// Android has no Firebase set up, so the phone raises them itself when a refresh
// finds something new.
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import type { Alert } from './shared/model'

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

export async function raiseAlert(a: Alert, delaySeconds = 0): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, {
      name: 'Traffic alerts',
      importance: Notifications.AndroidImportance.HIGH,
    })
  }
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
