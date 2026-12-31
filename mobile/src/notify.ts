// Alerts are local notifications: with free Apple signing there is no push, so
// the app raises them itself when a background refresh finds something new.
// This file only knows how to raise one. The background refresh comes later.
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import type { Alert } from './shared/model'

export const ALERT_CHANNEL = 'traffic-alerts'

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
})

export async function raiseAlert(a: Alert, delaySeconds = 0): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, {
      name: 'Traffic alerts',
      importance: Notifications.AndroidImportance.HIGH,
    })
  }
  const perm = await Notifications.requestPermissionsAsync()
  if (!perm.granted) return false
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${a.title}: ${a.agent}`,
      // Android has no subtitle line: it squeezes one into the header and cuts the title short.
      ...(Platform.OS === 'ios' ? { subtitle: `${a.namespace} · ${a.gateway}` } : {}),
      body: a.reason,
      data: { url: `agenttraffic:///alert/${a.id}` },
    },
    trigger: delaySeconds > 0
      ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: delaySeconds, channelId: ALERT_CHANNEL }
      : Platform.OS === 'android' ? { channelId: ALERT_CHANNEL } : null,
  })
  return true
}
