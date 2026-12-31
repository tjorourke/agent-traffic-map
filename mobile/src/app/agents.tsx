import { router } from 'expo-router'
import { useMemo, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { AGENT_FILTERS, agentMatches, groupAgents, type Agent, type AgentFilter } from '../shared/model'
import { useStore } from '../state'
import { AgentDetail } from '../ui/AgentDetail'
import { agentKey, AgentRow } from '../ui/AgentRow'
import { Columns, Glass, Label, Rise, Screen } from '../ui/kit'
import { tick } from '../ui/motion'
import { NoFleet } from '../ui/NoFleet'
import { font, useTheme, useWide } from '../ui/theme'

/** Every agent, grouped by namespace, like the web app's Agents panel: search, filter by state, tap for the detail. */
export default function Agents() {
  const p = useTheme()
  const wide = useWide()
  const { snapshot: s } = useStore()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<AgentFilter>('all')
  const [picked, pick] = useState<string | null>(null)
  const all = s?.fleet?.agents
  const shown = useMemo(() => (all ?? []).filter((a) => agentMatches(a, filter, query)), [all, filter, query])
  const groups = useMemo(() => groupAgents(shown), [shown])
  if (!s || !all) return <Screen title="Agents" health={s?.health}><NoFleet waiting={!s} /></Screen>

  const running = all.filter((a) => a.state === 'running').length
  const current = shown.find((a) => agentKey(a) === picked) ?? groups[0]?.agents[0]
  const open = (a: Agent) => (wide ? pick(agentKey(a)) : router.push(`/agent/${encodeURIComponent(agentKey(a))}`))
  const count = (f: AgentFilter) => all.filter((a) => agentMatches(a, f, '')).length

  const list = (
    <View style={{ gap: 12 }}>
      <Rise>
        <Glass style={{ gap: 10, paddingVertical: 12 }}>
          <TextInput
            testID="agents-search" value={query} onChangeText={setQuery} placeholder="Search agents and namespaces" placeholderTextColor={p.muted}
            autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" accessibilityLabel="Search agents and namespaces"
            style={{ minHeight: 44, borderRadius: 11, borderWidth: 1, borderColor: p.line, backgroundColor: p.card, paddingHorizontal: 12, fontFamily: font.medium, fontSize: 16, color: p.ink }} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {AGENT_FILTERS.map((f) => {
              const on = filter === f.value
              return (
                <Pressable key={f.value} testID={`agents-filter-${f.value}`} onPress={() => { tick(); setFilter(f.value) }} accessibilityRole="button" accessibilityState={{ selected: on }}
                  style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 5, backgroundColor: on ? p.accent : p.raise, borderWidth: 1, borderColor: on ? p.accent : p.line }}>
                  <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.ink2 }}>{f.label}</Text>
                  <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.muted, fontVariant: ['tabular-nums'] }}>{count(f.value)}</Text>
                </Pressable>
              )
            })}
          </View>
        </Glass>
      </Rise>
      {groups.map((g, i) => (
        <Rise key={g.namespace} i={i + 1}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 4, marginHorizontal: 4, marginBottom: 8, gap: 8 }}>
            <Label>{g.namespace}</Label>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: font.medium, fontSize: 12.5, color: p.muted }}>
              {g.running} running · {g.agents.length - g.running} not running{g.denied ? <Text style={{ color: p.block }}> · {g.denied} denied</Text> : null}
            </Text>
          </View>
          <Glass style={{ paddingVertical: 6 }}>
            {g.agents.map((a, k) => <AgentRow key={agentKey(a)} agent={a} last={k === g.agents.length - 1} selected={wide && current ? agentKey(current) === agentKey(a) : false} onPress={() => open(a)} />)}
          </Glass>
        </Rise>
      ))}
      {groups.length ? null : (
        <Rise i={1}>
          <Glass testID="agents-none" style={{ alignItems: 'center', paddingVertical: 24, gap: 6 }}>
            <Text style={{ fontFamily: font.bold, fontSize: 18, color: p.ink }}>{all.length ? 'No agent matches' : 'No agents'}</Text>
            <Text style={{ fontFamily: font.medium, fontSize: 14.5, color: p.muted, textAlign: 'center' }}>{all.length ? 'Change the search or the filter.' : 'The server reports no agents in the namespaces it watches.'}</Text>
          </Glass>
        </Rise>
      )}
    </View>
  )

  return (
    <Screen title="Agents" health={s.health} sub={`${all.length} ${all.length === 1 ? 'agent' : 'agents'} · ${running} running · last ${s.windowMinutes} min`}>
      {wide ? <Columns left={list} right={current ? <AgentDetail key={agentKey(current)} agent={current} /> : null} /> : list}
    </Screen>
  )
}
