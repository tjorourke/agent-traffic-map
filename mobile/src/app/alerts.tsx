import { router } from 'expo-router'
import { useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { webLink, type Alert } from '../shared/model'
import { useStore } from '../state'
import { AlertDetail } from '../ui/AlertDetail'
import { AlertRow } from '../ui/AlertRow'
import { Glass, Label, Rise, Screen, StateMark } from '../ui/kit'
import { tick } from '../ui/motion'
import { font, useTheme, useWide } from '../ui/theme'

export default function Alerts() {
  const p = useTheme()
  const wide = useWide()
  const { snapshot: s, sampleData, serverUrl } = useStore()
  const [picked, pick] = useState<string | null>(null)
  if (!s) return <Screen title="Alerts" sub="Waiting for the server"><View /></Screen>

  const open = s.alerts.filter((a) => !a.resolved)
  const earlier = s.alerts.filter((a) => a.resolved)
  const current = s.alerts.find((a) => a.id === picked) ?? open[0] ?? earlier[0]
  const details = (a: Alert) => router.push(`/alert/${encodeURIComponent(a.id)}`)
  const web = !sampleData && serverUrl ? (a: Alert) => Linking.openURL(webLink(serverUrl, a)) : undefined

  // Wide: a tap shows the alert alongside. Narrow: a tap opens the row in place, and a swipe offers the same actions.
  const rows = (list: Alert[]) => list.map((a, i) => wide ? (
    <AlertRow key={a.id} alert={a} last={i === list.length - 1} selected={current?.id === a.id} onPress={() => pick(a.id)} />
  ) : (
    <AlertRow key={a.id} alert={a} last={i === list.length - 1} expanded={picked === a.id}
      onPress={() => { tick(); pick(picked === a.id ? null : a.id) }}
      onDetails={() => details(a)} onWeb={web ? () => web(a) : undefined} />
  ))

  const list = (
    <View style={{ gap: 12 }}>
      <Rise>
        {open.length ? (
          <Glass style={{ paddingVertical: 6 }}>{rows(open)}</Glass>
        ) : (
          <Glass style={{ alignItems: 'center', paddingVertical: 28, gap: 10 }}>
            <StateMark health="healthy" size={44} />
            <Text style={{ fontFamily: font.bold, fontSize: 20, color: p.ink }}>Nothing open</Text>
            <Text style={{ fontFamily: font.medium, fontSize: 15, color: p.muted, textAlign: 'center' }}>No denied calls, bypasses, budget hits or gateway outages in the last {s.windowMinutes} minutes.</Text>
          </Glass>
        )}
      </Rise>
      {earlier.length ? (
        <Rise i={1}>
          <Label style={{ marginTop: 6, marginLeft: 4, marginBottom: 12 }}>Earlier</Label>
          <Glass style={{ paddingVertical: 6 }}>{rows(earlier)}</Glass>
        </Rise>
      ) : null}
    </View>
  )

  return (
    <Screen title="Alerts" health={s.health} sub={open.length ? `${open.length} open in the last ${s.windowMinutes} min` : 'Nothing open'}>
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>{list}</View>
          <View style={{ flex: 1 }}>{current ? <AlertDetail key={current.id} alert={current} /> : null}</View>
        </View>
      ) : list}
    </Screen>
  )
}
