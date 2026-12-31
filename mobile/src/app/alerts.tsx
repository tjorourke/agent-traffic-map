import { router } from 'expo-router'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { useStore } from '../state'
import { AlertDetail } from '../ui/AlertDetail'
import { AlertRow } from '../ui/AlertRow'
import { Glass, Label, Screen, StateMark } from '../ui/kit'
import { font, useTheme, useWide } from '../ui/theme'

export default function Alerts() {
  const p = useTheme()
  const wide = useWide()
  const { snapshot: s } = useStore()
  const [picked, pick] = useState<string | null>(null)
  const open = s.alerts.filter((a) => !a.resolved)
  const earlier = s.alerts.filter((a) => a.resolved)
  const current = s.alerts.find((a) => a.id === picked) ?? open[0] ?? earlier[0]
  const go = (id: string) => (wide ? pick(id) : router.push(`/alert/${id}`))

  const list = (
    <View style={{ gap: 12 }}>
      {open.length ? (
        <Glass style={{ paddingVertical: 6 }}>
          {open.map((a, i) => (
            <AlertRow key={a.id} alert={a} last={i === open.length - 1} selected={wide && current?.id === a.id} onPress={() => go(a.id)} />
          ))}
        </Glass>
      ) : (
        <Glass style={{ alignItems: 'center', paddingVertical: 28, gap: 10 }}>
          <StateMark health="healthy" size={44} />
          <Text style={{ fontFamily: font.bold, fontSize: 20, color: p.ink }}>Nothing open</Text>
          <Text style={{ fontFamily: font.medium, fontSize: 15, color: p.muted, textAlign: 'center' }}>No denied calls, bypasses, budget hits or gateway outages in the last {s.windowMinutes} minutes.</Text>
        </Glass>
      )}
      {earlier.length ? (
        <>
          <Label style={{ marginTop: 6, marginLeft: 4 }}>Earlier today</Label>
          <Glass style={{ paddingVertical: 6 }}>
            {earlier.map((a, i) => (
              <AlertRow key={a.id} alert={a} last={i === earlier.length - 1} selected={wide && current?.id === a.id} onPress={() => go(a.id)} />
            ))}
          </Glass>
        </>
      ) : null}
    </View>
  )

  return (
    <Screen title="Alerts" sub={open.length ? `${open.length} open in the last ${s.windowMinutes} min` : 'Nothing open'}>
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>{list}</View>
          <View style={{ flex: 1 }}>{current ? <AlertDetail alert={current} /> : null}</View>
        </View>
      ) : list}
    </Screen>
  )
}
