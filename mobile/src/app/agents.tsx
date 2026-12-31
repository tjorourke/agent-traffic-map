import { router } from 'expo-router'
import { useMemo, useState } from 'react'
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { AGENT_FILTERS, EMPTY_SHEET_FILTER, agentMatches, agentMatchesSheet, groupAgents, sheetFilterCount, type Agent, type AgentFilter, type AgentSheetFilter, type CredentialState } from '../shared/model'
import { useStore } from '../state'
import { groupInstances } from '../shared/instances'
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
  const [sheet, setSheet] = useState<AgentSheetFilter>(EMPTY_SHEET_FILTER)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [picked, pick] = useState<string | null>(null)
  const all = s?.fleet?.agents
  const shown = useMemo(() => (all ?? []).filter((a) => agentMatches(a, filter, query) && agentMatchesSheet(a, sheet)), [all, filter, query, sheet])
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
  if (!s || !all) return <Screen title="Agents" health={s?.health}><NoFleet waiting={!s} /></Screen>

  const running = all.filter((a) => a.state === 'running').length
  const current = shown.find((a) => agentKey(a) === picked) ?? groups[0]?.agents[0]
  const open = (a: Agent) => (wide ? pick(agentKey(a)) : router.push(`/agent/${encodeURIComponent(agentKey(a))}`))
  const count = (f: AgentFilter) => all.filter((a) => agentMatches(a, f, '')).length
  const activeSheet = sheetFilterCount(sheet)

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
            <Pressable testID="agents-open-filters" onPress={() => { tick(); setSheetOpen(true) }} accessibilityRole="button"
              style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 5, backgroundColor: activeSheet ? p.accent : p.raise, borderWidth: 1, borderColor: activeSheet ? p.accent : p.line }}>
              <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: activeSheet ? (p.dark ? '#1a1030' : '#ffffff') : p.ink2 }}>Filters{activeSheet ? ` · ${activeSheet}` : ''}</Text>
            </Pressable>
            {activeSheet ? (
              <Pressable testID="agents-clear-filters" onPress={() => { tick(); setSheet(EMPTY_SHEET_FILTER) }} accessibilityRole="button"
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

  return (
    <Screen title="Agents" health={s.health} sub={`${all.length} ${all.length === 1 ? 'agent' : 'agents'} · ${running} running · last ${s.windowMinutes} min`}>
      {wide ? <Columns left={list} right={current ? <AgentDetail key={agentKey(current)} agent={current} /> : null} /> : list}
      <Modal visible={sheetOpen} transparent animationType="slide" onRequestClose={() => setSheetOpen(false)}>
        <View testID="agents-filter-sheet" style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' }}>
          <View style={{ backgroundColor: p.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 14, borderTopWidth: 1, borderColor: p.line }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontFamily: font.bold, fontSize: 18, color: p.ink }}>Filter agents</Text>
              <Pressable testID="sheet-done" onPress={() => setSheetOpen(false)} accessibilityRole="button" style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
                <Text style={{ fontFamily: font.semi, fontSize: 15, color: p.accent }}>Done</Text>
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 12 }}>
              <View style={{ gap: 6 }}>
                <Label>Credential injected</Label>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {([['injected', 'Injected'], ['not_injected', 'Not injected'], ['unknown', 'Unknown']] as [CredentialState, string][]).map(([val, lbl]) => {
                    const on = sheet.credential === val
                    const n = all.filter((a) => (a.credential ?? 'unknown') === val).length
                    return (
                      <Pressable key={val} testID={`sheet-cred-${val}`} onPress={() => { tick(); setSheet((cur) => ({ ...cur, credential: cur.credential === val ? null : val })) }} accessibilityRole="button" accessibilityState={{ selected: on }}
                        style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: on ? p.accent : p.raise, borderWidth: 1, borderColor: on ? p.accent : p.line }}>
                        <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.ink2 }}>{lbl}</Text>
                        <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.muted }}>{n}</Text>
                      </Pressable>
                    )
                  })}
                </View>
              </View>
              <View style={{ gap: 6 }}>
                <Label>Tools used</Label>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {([['yes', 'Used tools'], ['no', 'No tool calls']] as ['yes' | 'no', string][]).map(([val, lbl]) => {
                    const on = sheet.tools === val
                    const n = all.filter((a) => val === 'yes' ? a.toolsUsed === true : a.toolsUsed === false).length
                    return (
                      <Pressable key={val} testID={`sheet-tools-${val}`} onPress={() => { tick(); setSheet((cur) => ({ ...cur, tools: cur.tools === val ? null : val })) }} accessibilityRole="button" accessibilityState={{ selected: on }}
                        style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: on ? p.accent : p.raise, borderWidth: 1, borderColor: on ? p.accent : p.line }}>
                        <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.ink2 }}>{lbl}</Text>
                        <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.muted }}>{n}</Text>
                      </Pressable>
                    )
                  })}
                </View>
              </View>
              <View style={{ gap: 6 }}>
                <Label>Egress</Label>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {([['allowed', 'Allowed'], ['denied', 'Denied']] as ['allowed' | 'denied', string][]).map(([val, lbl]) => {
                    const on = sheet.egress === val
                    const n = all.filter((a) => val === 'allowed' ? !!a.egressAllowed : !!a.egressDenied).length
                    return (
                      <Pressable key={val} testID={`sheet-egress-${val}`} onPress={() => { tick(); setSheet((cur) => ({ ...cur, egress: cur.egress === val ? null : val })) }} accessibilityRole="button" accessibilityState={{ selected: on }}
                        style={{ minHeight: 34, paddingHorizontal: 11, borderRadius: 17, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: on ? p.accent : p.raise, borderWidth: 1, borderColor: on ? p.accent : p.line }}>
                        <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.ink2 }}>{lbl}</Text>
                        <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.muted }}>{n}</Text>
                      </Pressable>
                    )
                  })}
                </View>
              </View>
            </ScrollView>
            {activeSheet ? (
              <Pressable testID="sheet-clear" onPress={() => { tick(); setSheet(EMPTY_SHEET_FILTER) }} accessibilityRole="button"
                style={{ minHeight: 40, borderRadius: 11, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: p.line }}>
                <Text style={{ fontFamily: font.semi, fontSize: 14.5, color: p.accent }}>Clear all</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </Modal>
    </Screen>
  )
}
