import { Pressable, Text, View } from 'react-native'
import { AGENT_STATE_LABEL, minutesText, type Agent, type AgentState } from '../shared/model'
import type { Palette } from '../shared/palette'
import { hasSeries, Spark } from './Spark'
import { font, useTheme } from './theme'

/** Running is green, suspended blue, the rest grey: the web app's badges. */
export function stateColor(p: Palette, s: AgentState): string {
  return s === 'running' || s === 'starting' ? p.allow : s === 'suspended' ? p.mcp : p.muted
}

/** "Running · 42 min": the state and how long the agent has been in it, when that was recorded. */
export function stateLine(a: Pick<Agent, 'state' | 'sinceMinutes'>): string {
  return a.sinceMinutes === null ? AGENT_STATE_LABEL[a.state] : `${AGENT_STATE_LABEL[a.state]} · ${minutesText(a.sinceMinutes)}`
}

export function AgentStatePill({ state }: { state: AgentState }) {
  const p = useTheme()
  const c = stateColor(p, state)
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 99, borderWidth: 1, borderColor: c, backgroundColor: p.raise }}>
      {/* A filled dot runs, a hollow one does not: colour is never the only cue. */}
      <View style={{ width: 7, height: 7, borderRadius: 3.5, borderWidth: 1.5, borderColor: c, backgroundColor: state === 'running' ? c : 'transparent' }} />
      <Text allowFontScaling={false} style={{ fontFamily: font.semi, fontSize: 12, color: c }}>{AGENT_STATE_LABEL[state]}</Text>
    </View>
  )
}

export function Flag({ label, color }: { label: string; color: string }) {
  const p = useTheme()
  return (
    <View style={{ paddingHorizontal: 7, paddingVertical: 1.5, borderRadius: 6, borderWidth: 1, borderColor: color, backgroundColor: p.raise }}>
      <Text allowFontScaling={false} style={{ fontFamily: font.semi, fontSize: 12, color }}>{label}</Text>
    </View>
  )
}

export const agentKey = (a: Pick<Agent, 'name' | 'namespace' | 'kagentInstance'>) => `${a.namespace}/${a.name}${a.kagentInstance === 'cluster-b' ? '@' + a.kagentInstance : ''}`

/** One agent in a list: its name and state, its request and denied counts, and its sparkline when it has one. */
export function AgentRow({ agent: a, onPress, selected, last, brief }: { agent: Agent; onPress: () => void; selected?: boolean; last?: boolean; brief?: boolean }) {
  const p = useTheme()
  return (
    <View style={{ borderBottomWidth: last || selected ? 0 : 1, borderBottomColor: p.line }}>
      <Pressable
        onPress={onPress} testID={a.kagentInstance === 'cluster-b' && a.name === 'invoice-triage' ? `agent-${a.name}@cluster-b` : `agent-${a.name}`} accessibilityRole="button"
        accessibilityLabel={`${a.name}, ${stateLine(a)}, ${a.requests} requests${a.denied ? `, ${a.denied} denied` : ''}${a.bypass ? ', bypass' : ''}`}
        style={({ pressed }) => ({ paddingVertical: 11, paddingHorizontal: 12, marginHorizontal: -8, borderRadius: 12, backgroundColor: selected ? p.raise : 'transparent', opacity: pressed ? 0.7 : 1, gap: 6 })}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.semi, fontSize: 16, color: p.ink }}>{a.name}</Text>
          <AgentStatePill state={a.state} />
          <Text style={{ fontFamily: font.medium, fontSize: 20, color: p.lineStrong, marginTop: -2 }}>›</Text>
        </View>
        {brief ? (
          <Text numberOfLines={1} style={{ fontFamily: font.medium, fontSize: 13, color: p.muted }}>
            {a.sinceMinutes === null ? 'No resume or suspend recorded' : `for ${minutesText(a.sinceMinutes)}`}{a.worker ? ` · ${a.worker}` : ''}
          </Text>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: font.medium, fontSize: 13, color: p.muted, fontVariant: ['tabular-nums'] }}>
              <Text style={{ fontFamily: font.bold, color: p.ink2 }}>{a.requests.toLocaleString('en-GB')}</Text> {a.requests === 1 ? 'request' : 'requests'}
            </Text>
            {a.denied ? <Flag label={`${a.denied.toLocaleString('en-GB')} denied`} color={p.block} /> : null}
            {a.bypass ? <Flag label="Bypass" color={p.warn} /> : null}
            <View style={{ flex: 1 }} />
            {hasSeries(a.series) ? <Spark series={a.series} color={p.accent} width={72} height={18} /> : null}
          </View>
        )}
      </Pressable>
    </View>
  )
}
