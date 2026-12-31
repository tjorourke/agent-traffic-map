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

/** Called whenever there is a new snapshot: by the open app, and by the background refresh. */
export async function refreshAndroidWidgets(snapshot: Snapshot) {
  for (const name of Object.keys(VIEWS) as Name[]) {
    await requestWidgetUpdate({ widgetName: name, renderWidget: () => render(name, snapshot), widgetNotFound: () => {} })
  }
}

async function stored(): Promise<Snapshot> {
  try {
    const v = await AsyncStorage.getItem(WIDGET_SNAPSHOT_KEY)
    if (v) return JSON.parse(v) as Snapshot
  } catch { /* fall through */ }
  return sample('healthy')
}

/** Called by Android when a widget is added, resized or due its own periodic update. */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  if (props.widgetAction === 'WIDGET_DELETED') return
  const name = props.widgetInfo.widgetName as Name
  if (!VIEWS[name]) return
  // Draw what is already known straight away, then ask the server on the launcher's timer.
  props.renderWidget(render(name, await stored()))
  if (props.widgetAction === 'WIDGET_UPDATE') {
    const { backgroundSync } = await import('../../sync')
    props.renderWidget(render(name, await backgroundSync()))
  }
}
