import { router } from 'expo-router'
import { Text, View } from 'react-native'
import { HEALTH_LABEL, metrics } from '../shared/model'
import { tone } from '../shared/palette'
import { useStore } from '../state'
import { AlertRow } from '../ui/AlertRow'
import { Glass, Label, Screen, StateMark } from '../ui/kit'
import { font, useTheme, useWide } from '../ui/theme'

export default function Status() {
  const p = useTheme()
  const wide = useWide()
  const { snapshot: s } = useStore()
  const t = tone(p, s.health)
  const open = s.alerts.filter((a) => !a.resolved)
  const shown = (open.length ? open : s.alerts).slice(0, wide ? 5 : 3)

  const hero = (
    <Glass band={t.band} style={{ paddingLeft: 21 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <StateMark health={s.health} size={54} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: font.bold, fontSize: 30, letterSpacing: -0.7, color: p.ink }}>{HEALTH_LABEL[s.health]}</Text>
          <Text style={{ fontFamily: font.medium, fontSize: 16, lineHeight: 22, color: p.ink2, marginTop: 2 }}>{s.reason}</Text>
        </View>
      </View>
    </Glass>
  )

  const grid = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {metrics(s.counts).map((m) => {
        const hot = m.value > 0
        return (
          <Glass key={m.key} style={{ flexBasis: '47%', flexGrow: 1, paddingVertical: 14 }}>
            <Label>{m.label}</Label>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 4 }}>
              <Text style={{ fontFamily: font.bold, fontSize: 34, letterSpacing: -1, fontVariant: ['tabular-nums'], color: hot ? tone(p, m.tone).ink : p.ink }}>{m.value}</Text>
              {m.key === 'gatewaysDown' ? <Text style={{ fontFamily: font.medium, fontSize: 16, color: p.muted }}>of {s.counts.gatewaysTotal}</Text> : null}
            </View>
          </Glass>
        )
      })}
    </View>
  )

  const latest = (
    <Glass style={{ paddingBottom: 6 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
        <Label>{open.length ? 'Latest alerts' : 'Last alert'}</Label>
        <Text onPress={() => router.replace('/alerts')} style={{ fontFamily: font.semi, fontSize: 14, color: p.accent }}>See all</Text>
      </View>
      {shown.map((a, i) => (
        <AlertRow key={a.id} alert={a} last={i === shown.length - 1} onPress={() => router.push(`/alert/${a.id}`)} />
      ))}
    </Glass>
  )

  const foot = (
    <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted, textAlign: 'center', marginTop: 2 }}>
      {s.counts.agents} agents · {s.counts.calls.toLocaleString('en-GB')} calls through the gateway
    </Text>
  )

  return (
    <Screen title="Agent Traffic" sub={`Last ${s.windowMinutes} min · updated just now`}>
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
          <View style={{ flex: 1, gap: 12 }}>{hero}{grid}{foot}</View>
          <View style={{ flex: 1 }}>{latest}</View>
        </View>
      ) : (
        <View style={{ gap: 12 }}>{hero}{grid}{latest}{foot}</View>
      )}
    </Screen>
  )
}
