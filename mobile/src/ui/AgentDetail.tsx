import { Linking, Text, View } from 'react-native'
import { ago, minutesText, webLink, type Agent, type AgentEvent } from '../shared/model'
import { useStore } from '../state'
import { AgentStatePill } from './AgentRow'
import { Button, Glass, Label, Rise } from './kit'
import { hasSeries, Spark } from './Spark'
import { font, useTheme } from './theme'

function Count({ label, value, color }: { label: string; value: number; color: string }) {
  const p = useTheme()
  return (
    <View style={{ flex: 1 }}>
      <Label>{label}</Label>
      <Text style={{ fontFamily: font.bold, fontSize: 26, letterSpacing: -0.6, color: value ? color : p.ink, fontVariant: ['tabular-nums'], marginTop: 2 }}>{value.toLocaleString('en-GB')}</Text>
    </View>
  )
}

function Field({ name, value, last }: { name: string; value?: string; last?: boolean }) {
  const p = useTheme()
  if (!value) return null
  return (
    <View style={{ flexDirection: 'row', gap: 12, paddingVertical: 11, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <Text style={{ width: 96, fontFamily: font.medium, fontSize: 14.5, color: p.muted }}>{name}</Text>
      <Text selectable style={{ flex: 1, fontFamily: font.mono, fontSize: 14.5, color: p.ink }}>{value}</Text>
    </View>
  )
}

const EVENT_WORD: Record<AgentEvent['kind'], string> = { allowed: 'Allowed', denied: 'Denied', bypass: 'Bypass', lifecycle: 'Lifecycle' }

function EventRow({ event: e, last }: { event: AgentEvent; last: boolean }) {
  const p = useTheme()
  const c = e.kind === 'denied' ? p.block : e.kind === 'bypass' ? p.warn : e.kind === 'lifecycle' ? p.mcp : p.allow
  // The server's detail often starts with the outcome ("allowed · 212 ms"), which the coloured word already says.
  const detail = e.detail?.replace(/^(allowed|denied|bypass)\b[\s·,:-]*/i, '')
  return (
    <View style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <View style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: c, marginTop: 6 }} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <Text numberOfLines={2} style={{ flex: 1, fontFamily: font.semi, fontSize: 15, color: p.ink }}>{e.title}</Text>
          <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: p.muted }}>{ago(e.at)}</Text>
        </View>
        <Text numberOfLines={2} style={{ fontFamily: font.medium, fontSize: 13, color: p.muted, marginTop: 1 }}>
          <Text style={{ fontFamily: font.semi, color: c }}>{EVENT_WORD[e.kind]}</Text>{detail ? ` · ${detail}` : ''}
        </Text>
      </View>
    </View>
  )
}

/** Everything the phone knows about one agent: its state, its counts, where it runs and what it last did. */
export function AgentDetail({ agent: a }: { agent: Agent }) {
  const p = useTheme()
  const { serverUrl, sampleData, snapshot } = useStore()
  const canOpen = !!serverUrl && !sampleData
  const fields = [['Namespace', a.namespace], ['Pool', a.pool], ['Worker', a.worker]].filter(([, v]) => v) as [string, string][]
  return (
    <Rise style={{ gap: 12 }}>
      <Glass testID="agent-detail">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <AgentStatePill state={a.state} />
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.medium, fontSize: 13.5, color: p.muted }}>
            {a.sinceMinutes === null ? 'No resume or suspend recorded' : `for ${minutesText(a.sinceMinutes)}`}
          </Text>
        </View>
        <Text style={{ fontFamily: font.bold, fontSize: 22, letterSpacing: -0.3, color: p.ink }}>{a.name}</Text>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
          <Count label="Requests" value={a.requests} color={p.ink} />
          <Count label="Denied" value={a.denied} color={p.block} />
          <Count label="Bypass" value={a.bypass} color={p.warn} />
        </View>
        {hasSeries(a.series) ? (
          <View style={{ marginTop: 14 }}>
            <Label style={{ marginBottom: 6 }}>Requests, last {snapshot?.windowMinutes ?? 60} min</Label>
            <Spark series={a.series} color={p.accent} height={36} />
          </View>
        ) : null}
      </Glass>
      {fields.length ? (
        <Glass style={{ paddingVertical: 6 }}>
          {fields.map(([name, value], i) => <Field key={name} name={name} value={value} last={i === fields.length - 1} />)}
        </Glass>
      ) : null}
      <Glass style={{ paddingBottom: 6 }}>
        <Label>Recent events</Label>
        {a.events.length
          ? a.events.map((e, i) => <EventRow key={`${e.at}-${i}`} event={e} last={i === a.events.length - 1} />)
          : <Text style={{ fontFamily: font.medium, fontSize: 14.5, color: p.muted, paddingVertical: 10 }}>Nothing recorded in this window.</Text>}
      </Glass>
      <Button primary label="Open in web app" disabled={!canOpen} onPress={() => Linking.openURL(webLink(serverUrl, a))} />
      {!canOpen ? (
        <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted, textAlign: 'center' }}>
          {sampleData ? 'This is a made-up agent. Connect to a server in Settings to open real ones in the web app.' : 'Add a server URL in Settings to open agents in the web app.'}
        </Text>
      ) : null}
    </Rise>
  )
}
