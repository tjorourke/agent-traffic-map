import { router } from 'expo-router'
import { Linking, Text, View } from 'react-native'
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated'
import { ago, HEALTH_LABEL, metrics, MODE_LABEL, webLink } from '../shared/model'
import { tone } from '../shared/palette'
import { useStore } from '../state'
import { AlertRow } from '../ui/AlertRow'
import { Button, DemoBadge, Glass, Label, Pill, Rise, Screen } from '../ui/kit'
import { RollingNumber } from '../ui/RollingNumber'
import { StateBand, StateRing } from '../ui/StateRing'
import { TrafficLane } from '../ui/TrafficLane'
import { font, useTheme, useWide } from '../ui/theme'
import { useNow } from '../ui/useNow'

const fade = () => FadeIn.duration(320).reduceMotion(ReduceMotion.Never)

/** Connected to a server that has not answered yet, or cannot be reached and has never been. */
function Waiting() {
  const p = useTheme()
  const { error, refresh, refreshing } = useStore()
  return (
    <Rise>
      <Glass style={{ gap: 12, alignItems: 'center', paddingVertical: 28 }}>
        <Text style={{ fontFamily: font.bold, fontSize: 22, color: p.ink }}>{error ? 'No status yet' : 'Connecting'}</Text>
        <Text style={{ fontFamily: font.medium, fontSize: 15.5, lineHeight: 22, color: p.muted, textAlign: 'center' }}>
          {error || 'Asking the server for its status.'}
        </Text>
        {error ? <Button label={refreshing ? 'Trying' : 'Try again'} onPress={refresh} disabled={refreshing} /> : null}
        {error ? <Text onPress={() => router.replace('/settings')} style={{ fontFamily: font.semi, fontSize: 15, color: p.accent, paddingVertical: 4 }}>Open Settings</Text> : null}
      </Glass>
    </Rise>
  )
}

export default function Status() {
  const p = useTheme()
  const wide = useWide()
  const now = useNow()
  const { snapshot: s, sampleData, error, updatedAt, beat, serverUrl, story, playStory } = useStore()
  if (!s) return <Screen title="Agent Traffic"><Waiting /></Screen>

  const t = tone(p, s.health)
  const open = s.alerts.filter((a) => !a.resolved)
  // Incidents before warnings, newest first within each, so the reason for the state is the first row.
  const shown = (open.length ? [...open].sort((a, b) => Number(b.severity === 'incident') - Number(a.severity === 'incident')) : s.alerts).slice(0, wide ? 5 : 3)

  const hero = (
    <Glass band={<StateBand health={s.health} />} style={{ paddingLeft: 23 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}>
        {/* A new alert or a pull to refresh runs the ring's pulses again. A routine poll does not. */}
        <StateRing health={s.health} size={54} beat={`${beat}:${s.cursor}`} />
        <View style={{ flex: 1 }}>
          <Animated.Text key={s.health} entering={fade()} style={{ fontFamily: font.bold, fontSize: 30, letterSpacing: -0.7, color: p.ink }}>{HEALTH_LABEL[s.health]}</Animated.Text>
          <Animated.Text key={s.reason} entering={fade()} style={{ fontFamily: font.medium, fontSize: 16, lineHeight: 22, color: p.ink2, marginTop: 2 }}>{s.reason}</Animated.Text>
        </View>
      </View>
    </Glass>
  )

  const stale = error ? (
    <Glass style={{ paddingVertical: 12, borderColor: tone(p, 'warning').band }}>
      <Text style={{ fontFamily: font.medium, fontSize: 14.5, lineHeight: 20, color: p.ink2 }}>
        {error} Showing the figures from {ago(new Date(updatedAt).toISOString(), now)}.
      </Text>
    </Glass>
  ) : null

  // Offered whenever the figures are not a server's: nothing connected, or a sample state chosen.
  const demo = sampleData && !story ? (
    <Rise i={1}>
      <Glass style={{ gap: 10, borderColor: p.accent }}>
        <Label>Finance demo</Label>
        <Text style={{ fontFamily: font.medium, fontSize: 14.5, lineHeight: 20, color: p.ink2 }}>
          A two and a half minute story with made-up data: a token budget runs out, attacks are blocked, an agent goes round the gateway, then it all recovers. No server needed.
        </Text>
        <Button primary label="Play finance demo" testID="play-demo" onPress={playStory} />
      </Glass>
    </Rise>
  ) : null

  const grid = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {metrics(s.counts).map((m, i) => {
        const hot = m.value > 0
        return (
          <Rise key={m.key} i={i + 1} style={{ flexBasis: '47%', flexGrow: 1 }}>
            <Glass style={{ paddingVertical: 14 }}>
              <Label>{m.label}</Label>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 4 }}>
                <RollingNumber value={m.value} height={40} style={{ fontFamily: font.bold, fontSize: 34, letterSpacing: -1, fontVariant: ['tabular-nums'], color: hot ? tone(p, m.tone).ink : p.ink }} />
                {m.key === 'gatewaysDown' ? <Text style={{ fontFamily: font.medium, fontSize: 16, color: p.muted }}>of {s.counts.gatewaysTotal}</Text> : null}
              </View>
            </Glass>
          </Rise>
        )
      })}
    </View>
  )

  const lane = (
    <Rise i={5}>
      <Glass style={{ paddingVertical: 14 }}><TrafficLane snapshot={s} /></Glass>
    </Rise>
  )

  const latest = shown.length ? (
    <Rise i={6}>
      <Glass style={{ paddingBottom: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
          <Label>{open.length ? 'Latest alerts' : 'Last alert'}</Label>
          <Text onPress={() => router.replace('/alerts')} style={{ fontFamily: font.semi, fontSize: 14, color: p.accent }}>See all</Text>
        </View>
        {shown.map((a, i) => (
          <AlertRow key={a.id} alert={a} last={i === shown.length - 1} onPress={() => router.push(`/alert/${encodeURIComponent(a.id)}`)} />
        ))}
      </Glass>
    </Rise>
  ) : null

  const foot = (
    <Rise i={7}>
      <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted, textAlign: 'center', marginTop: 2 }}>
        {s.counts.agents} agents · {s.counts.calls.toLocaleString('en-GB')} calls through the gateway
        {s.counts.agentsWithErrors ? ` · ${s.counts.agentsWithErrors} with errors` : ''}
      </Text>
      {!sampleData && serverUrl ? (
        <Text onPress={() => Linking.openURL(webLink(serverUrl))} accessibilityRole="link" style={{ fontFamily: font.semi, fontSize: 14.5, color: p.accent, textAlign: 'center', paddingVertical: 10 }}>Open the web app</Text>
      ) : null}
    </Rise>
  )

  const mode = s.mode === 'demo' ? <DemoBadge /> : <Pill label={MODE_LABEL[s.mode]} dot={s.mode === 'live' ? tone(p, 'healthy').band : undefined} />
  return (
    <Screen title="Agent Traffic" health={s.health} right={mode}
      sub={story ? 'Made-up data · no server is being asked' : `Last ${s.windowMinutes} min · updated ${ago(new Date(updatedAt).toISOString(), now)}`}>
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
          <View style={{ flex: 1, gap: 12 }}><Rise>{hero}</Rise>{demo}{stale}{grid}{lane}{foot}</View>
          <View style={{ flex: 1 }}>{latest}</View>
        </View>
      ) : (
        <View style={{ gap: 12 }}><Rise>{hero}</Rise>{demo}{stale}{grid}{lane}{latest}{foot}</View>
      )}
    </Screen>
  )
}
