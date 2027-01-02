import { router } from 'expo-router'
import { useMemo, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { useAgentFilter } from '../agent-filters'
import {
  AGENT_CHIPS, EMPTY_AGENT_FILTER, agentFilterActive, chipFacetCount, filterAgents, namespaceFacets, toggleChip, toggleNamespace,
} from '../shared/agent-filters'
import { groupAgents, type Agent } from '../shared/model'
import { useStore } from '../state'
import { groupInstances } from '../shared/instances'
import { AgentDetail } from '../ui/AgentDetail'
import { agentKey, AgentRow } from '../ui/AgentRow'
import { Columns, Glass, Label, Rise, Screen } from '../ui/kit'
import { tick } from '../ui/motion'
import { NoFleet } from '../ui/NoFleet'
import { font, useTheme, useWide } from '../ui/theme'

function Chip({ id, label, count, on, onPress }: { id: string; label: string; count: number; on: boolean; onPress: () => void }) {
  const p = useTheme()
  const ink = on ? (p.dark ? '#1a1030' : '#ffffff') : p.ink2
  return (
    <Pressable testID={id} onPress={() => { tick(); onPress() }} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 5, backgroundColor: on ? p.accent : p.raise, borderWidth: 1, borderColor: on ? p.accent : p.line, opacity: !on && count === 0 ? 0.55 : 1 }}>
      <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: ink }}>{label}</Text>
      <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: on ? ink : p.muted, fontVariant: ['tabular-nums'] }}>{count}</Text>
    </Pressable>
  )
}

/** Every agent, grouped by namespace, like the web app's Agents panel: search, namespaces, filter chips, tap for the detail. */
export default function Agents() {
  const p = useTheme()
  const wide = useWide()
  const { snapshot: s } = useStore()
  const { filter, setFilter } = useAgentFilter()
  const [picked, pick] = useState<string | null>(null)
  const all = s?.fleet?.agents
  const shown = useMemo(() => filterAgents(all ?? [], filter), [all, filter])
  const groups = useMemo(() => {
    if (all?.some((a) => a.kagentInstance)) {
      return groupInstances(shown, all).map((g) => ({
        instance: g.instance, namespace: g.instance, clash: g.nameClash,
        agents: groupAgents(g.agents).flatMap((x) => x.agents),
        running: g.agents.filter((a) => a.state === 'running').length,
        denied: g.agents.reduce((n, a) => n + a.denied, 0),
      }))
    }
    return groupAgents(shown).map((g) => ({ ...g, instance: null as string | null, clash: false }))
  }, [shown, all])
  const namespaces = useMemo(() => namespaceFacets(all ?? [], filter), [all, filter])
  if (!s || !all) return <Screen title="Agents" health={s?.health}><NoFleet waiting={!s} /></Screen>

  const running = all.filter((a) => a.state === 'running').length
  const current = shown.find((a) => agentKey(a) === picked) ?? groups[0]?.agents[0]
  const open = (a: Agent) => (wide ? pick(agentKey(a)) : router.push(`/agent/${encodeURIComponent(agentKey(a))}`))
  const active = agentFilterActive(filter)

  const list = (
    <View style={{ gap: 12 }}>
      <Rise>
        <Glass style={{ gap: 10, paddingVertical: 12 }}>
          <TextInput
            testID="agents-search" value={filter.q} onChangeText={(q) => setFilter((cur) => ({ ...cur, q }))} placeholder="Search agents and namespaces" placeholderTextColor={p.muted}
            autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" accessibilityLabel="Search agents and namespaces"
            style={{ minHeight: 44, borderRadius: 11, borderWidth: 1, borderColor: p.line, backgroundColor: p.card, paddingHorizontal: 12, fontFamily: font.medium, fontSize: 16, color: p.ink }} />
          {namespaces.length > 1 ? (
            <View style={{ gap: 6 }}>
              <Label>Namespaces</Label>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {namespaces.map((n) => (
                  <Chip key={n.ns} id={`agents-ns-${n.ns}`} label={n.ns} count={n.count} on={filter.namespaces.includes(n.ns)} onPress={() => setFilter((cur) => toggleNamespace(cur, n.ns))} />
                ))}
              </View>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {AGENT_CHIPS.map((c) => (
              <Chip key={c.key} id={`agents-filter-${c.key}`} label={c.label} count={chipFacetCount(all, filter, c.key)} on={filter.chips.includes(c.key)} onPress={() => setFilter((cur) => toggleChip(cur, c.key))} />
            ))}
            {active ? (
              <Pressable testID="agents-clear-filters" onPress={() => { tick(); setFilter(EMPTY_AGENT_FILTER) }} accessibilityRole="button"
                style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: p.card, borderWidth: 1, borderColor: p.accent }}>
                <Text style={{ fontFamily: font.semi, fontSize: 13, color: p.accent }}>Clear all</Text>
              </Pressable>
            ) : null}
          </View>
        </Glass>
      </Rise>
      {groups.map((g, i) => (
        <Rise key={g.namespace} i={i + 1}>
          <View testID={g.instance ? 'instance-group-' + g.instance : undefined}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 4, marginHorizontal: 4, marginBottom: 8, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }} testID={g.instance ? 'instance-' + g.instance : undefined}>
              <Label>{g.namespace}</Label>
              {g.instance ? [...new Set(g.agents.map((a) => a.namespace))].map((ns) => <Text key={ns} style={{ fontFamily: font.medium, fontSize: 12.5, color: p.muted }}>{ns}</Text>) : null}
              {g.clash ? <Text style={{ fontFamily: font.semi, fontSize: 12.5, color: p.warn }}>name clash</Text> : null}
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: font.medium, fontSize: 12.5, color: p.muted }}>
              {g.running} running · {g.agents.length - g.running} not running{g.denied ? <Text style={{ color: p.block }}> · {g.denied} denied</Text> : null}
            </Text>
          </View>
          <Glass style={{ paddingVertical: 6 }}>
            {g.agents.map((a, k) => <AgentRow key={agentKey(a)} agent={a} last={k === g.agents.length - 1} selected={wide && current ? agentKey(current) === agentKey(a) : false} onPress={() => open(a)} />)}
          </Glass>
          </View>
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

  const sub = active
    ? `${shown.length} of ${all.length} ${all.length === 1 ? 'agent' : 'agents'} · ${shown.filter((a) => a.state === 'running').length} running · last ${s.windowMinutes} min`
    : `${all.length} ${all.length === 1 ? 'agent' : 'agents'} · ${running} running · last ${s.windowMinutes} min`

  return (
    <Screen title="Agents" health={s.health} sub={sub}>
      {wide ? <Columns left={list} right={current ? <AgentDetail key={agentKey(current)} agent={current} /> : null} /> : list}
    </Screen>
  )
}
