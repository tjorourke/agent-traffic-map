// The one place the app hands its snapshot to the Home Screen widgets.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import type { Snapshot } from '../shared/model'

export const WIDGET_SNAPSHOT_KEY = 'widget-snapshot'
export const IOS_APP_GROUP = 'group.com.example.agenttraffic'

export async function publishToWidgets(snapshot: Snapshot) {
  try {
    if (Platform.OS === 'android') {
      await AsyncStorage.setItem(WIDGET_SNAPSHOT_KEY, JSON.stringify(snapshot))
      const { refreshAndroidWidgets } = await import('./android/refresh')
      await refreshAndroidWidgets(snapshot)
    } else if (Platform.OS === 'ios') {
      const { ExtensionStorage } = await import('@bacons/apple-targets')
      new ExtensionStorage(IOS_APP_GROUP).set('snapshot', JSON.stringify(snapshot))
      ExtensionStorage.reloadWidget()
    }
  } catch (e) {
    console.warn('widget publish failed', e)
  }
}
