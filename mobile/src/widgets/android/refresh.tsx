import AsyncStorage from '@react-native-async-storage/async-storage'
import { requestWidgetUpdate, type WidgetTaskHandlerProps } from 'react-native-android-widget'
import type { Snapshot } from '../../shared/model'
import { sample } from '../../shared/sample'
import { WIDGET_SNAPSHOT_KEY } from '../publish'
import { TrafficMedium, TrafficSmall } from './TrafficWidgets'

const VIEWS = { TrafficSmall, TrafficMedium } as const
type Name = keyof typeof VIEWS

const render = (name: Name, snapshot: Snapshot) => {
  const View = VIEWS[name]
  return { light: <View snapshot={snapshot} dark={false} />, dark: <View snapshot={snapshot} dark /> }
}

/** Called by the app whenever it has a new snapshot. */
export async function refreshAndroidWidgets(snapshot: Snapshot) {
  for (const name of Object.keys(VIEWS) as Name[]) {
    await requestWidgetUpdate({ widgetName: name, renderWidget: () => render(name, snapshot), widgetNotFound: () => {} })
  }
}

/** Called by Android when a widget is added, resized or due its periodic update. */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  if (props.widgetAction === 'WIDGET_DELETED') return
  const stored = await AsyncStorage.getItem(WIDGET_SNAPSHOT_KEY)
  const snapshot: Snapshot = stored ? JSON.parse(stored) : sample('healthy')
  const name = props.widgetInfo.widgetName as Name
  if (VIEWS[name]) props.renderWidget(render(name, snapshot))
}
