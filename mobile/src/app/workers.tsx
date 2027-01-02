import { router } from 'expo-router'
import { Text, View } from 'react-native'
import { agentFilterActive, filterAgents } from '../shared/agent-filters'
import { poolLabel, poolTotals, pressureTone, type Agent, type Pool } from '../shared/model'
import { tone } from '../shared/palette'
import { useAgentFilter } from '../agent-filters'
import { useStore } from '../state'
import { agentKey, AgentRow } from '../ui/AgentRow'
import { Dial } from '../ui/Dial'
import { Columns, Glass, Label, Rise, Screen } from '../ui/kit'
import { NoFleet } from '../ui/NoFleet'
import { font, useTheme, useWide } from '../ui/theme'

/** One pip per slot. A very large pool shares forty pips out, as the web card does. */
function Pips({ slots, used, color }: { slots: number; used: number; color: string }) {
  const p = useTheme()
  const n = Math.min(slots, 40)
  const on = slots <= 40 ? used : used ? Math.max(1, Math.round((used / slots) * n)) : 0
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
      {Array.from({ length: n }, (_, i) => (
        <View key={i} style={{ width: 12, height: 12, borderRadius: 3.5, backgroundColor: i < on ? color : 'transparent', borderWidth: 1.5, borderColor: i < on ? color : p.lineStrong }} />
      ))}
    </View>
  )
}

function PoolCard({ pool, all }: { pool: Pool; all: Pool[] }) {
  const p = useTheme()
  const t = poolTotals([pool])
  const c = t.pressure >= 0.75 ? tone(p, pressureTone(t.pressure)).band : p.accent
  return (
    <Glass testID={`pool-${pool.id}`} style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.bold, fontSize: 17, color: p.ink }}>{poolLabel(pool.id, all)}</Text>
        <Text style={{ fontFamily: font.bold, fontSize: 15, color: p.ink, fontVariant: ['tabular-nums'] }}>{t.used} <Text style={{ fontFamily: font.medium, color: p.muted }}>of {t.slots}</Text></Text>
      </View>
      <Pips slots={t.slots} used={t.used} color={c} />
      <Text style={{ fontFamily: font.medium, fontSize: 13, color: p.muted }}>
        {t.free} free · {pool.workers.length} {pool.workers.length === 1 ? 'worker' : 'workers'}{pool.runtimeClass ? ` · ${pool.runtimeClass} runtime class` : ''}
      </Text>
      {pool.workers.map((w) => (
        <View key={w.id} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: p.line }}>
          <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: font.mono, fontSize: 13, color: p.ink2 }}>{w.id}</Text>
          <Text style={{ fontFamily: font.semi, fontSize: 13, color: p.ink, fontVariant: ['tabular-nums'] }}>{w.used}/{w.slots}</Text>
          {/* Pushed to the right by the row, not by textAlign: Android cuts the start off a right-aligned line that does not fit. */}
          <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'flex-end' }}>
            <Text numberOfLines={1} ellipsizeMode="tail" style={{ flexShrink: 1, fontFamily: font.medium, fontSize: 12.5, color: p.muted }}>{w.agents.length ? w.agents.join(', ') : 'no agent named'}</Text>
          </View>
        </View>
      ))}
    </Glass>
  )
}

const ORDER = { running: 0, starting: 1, suspended: 2, idle: 3, pending: 4, unknown: 5 } as const

/** The worker pool: how full it is now, each pool, and every agent with its state and how long it has been in it. */
export default function Workers() {
  const p = useTheme()
  const wide = useWide()
  const { snapshot: s } = useStore()
  const { filter } = useAgentFilter()
  const fleet = s?.fleet
  if (!s || !fleet) return <Screen title="Workers" health={s?.health}><NoFleet waiting={!s} /></Screen>

  const t = poolTotals(fleet.pools)
  const n = (state: Agent['state']) => fleet.agents.filter((a) => a.state === state).length
  const narrowed = agentFilterActive(filter)
  const agents = [...filterAgents(fleet.agents, filter)].sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.sinceMinutes ?? 1e9) - (b.sinceMinutes ?? 1e9) || a.name.localeCompare(b.name))
  const ink = tone(p, pressureTone(t.pressure)).ink

  const dial = (
    <Rise>
      <Glass testID="pool-dial" style={{ alignItems: 'center', paddingTop: 20, paddingBottom: 16 }}>
        {fleet.pools.length ? (
          <>
            <Dial pressure={t.pressure} size={wide ? 240 : 216}>
              <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: 46, letterSpacing: -1.5, color: p.ink, fontVariant: ['tabular-nums'] }}>{t.used}</Text>
              <Text allowFontScaling={false} style={{ fontFamily: font.medium, fontSize: 15, color: p.muted, marginTop: -4 }}>of {t.slots} slots</Text>
            </Dial>
            <Text testID="pool-free" style={{ fontFamily: font.bold, fontSize: 17, color: t.pressure >= 0.75 ? ink : p.ink, marginTop: -6 }}>
              {t.free} free{t.pressure >= 0.9 ? ' · nearly full' : ''}
            </Text>
          </>
        ) : (
          <Text style={{ fontFamily: font.medium, fontSize: 15, lineHeight: 21, color: p.muted, textAlign: 'center', paddingVertical: 12 }}>No Agent Substrate worker pool was reported.</Text>
        )}
        <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.muted, marginTop: 6, textAlign: 'center' }}>
          {n('running')} running · {n('suspended')} suspended · {n('idle')} idle
        </Text>
        <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: p.muted, marginTop: 6, textAlign: 'center' }}>Current values. No source keeps slot history.</Text>
      </Glass>
    </Rise>
  )
  const pools = fleet.pools.map((pool, i) => <Rise key={pool.id} i={i + 1}><PoolCard pool={pool} all={fleet.pools} /></Rise>)
  const list = (
    <Rise i={fleet.pools.length + 1}>
      <Label style={{ marginTop: 6, marginLeft: 4, marginBottom: 8 }}>{narrowed ? 'Agents · ' + agents.length + ' of ' + fleet.agents.length : 'Agents'}</Label>
      <Glass style={{ paddingVertical: 6 }}>
        {agents.length
          ? agents.map((a, i) => <AgentRow key={agentKey(a)} agent={a} brief last={i === agents.length - 1} onPress={() => router.push(`/agent/${encodeURIComponent(agentKey(a))}?from=workers`)} />)
          : <Text style={{ fontFamily: font.medium, fontSize: 14.5, color: p.muted, paddingVertical: 10 }}>{narrowed ? 'No agent matches the filter.' : 'No agents.'}</Text>}
      </Glass>
    </Rise>
  )

  return (
    <Screen title="Workers" health={s.health} sub={fleet.pools.length ? `${fleet.pools.length} ${fleet.pools.length === 1 ? 'pool' : 'pools'} · ${t.used} of ${t.slots} slots in use` : 'No worker pool'}>
      {wide
        ? <Columns left={<View style={{ gap: 12 }}>{dial}{pools}</View>} right={list} />
        : <View style={{ gap: 12 }}>{dial}{pools}{list}</View>}
    </Screen>
  )
}
