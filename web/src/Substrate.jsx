// The Agents column: search at the top, then the worker pools and
// every agent. Running and transitional agents hold a slot and get a card;
// suspended and idle ones are one line each and expand where they are.
import { useState } from 'react'
import { CapacityBar } from './WorkerTray.jsx'
import IdDot, { inked } from './Identity.jsx'
import { LIFE, ago, friendly, num } from './lib.js'

const GROUPS = [
  ['Running', ['Running'], Infinity], ['Transitional', ['Starting', 'Resuming', 'Snapshotting'], Infinity],
  ['Suspended', ['Suspended'], 4], ['Idle', ['Idle', 'Failed'], 4],
]
const CARDS = new Set(['Running', 'Transitional'])

export const Shield = () => (
  <svg width="10" height="11" viewBox="0 0 10 11" aria-hidden="true"><path d="M5 0 10 2v3.5C10 8.500 8 10.200 5 11 2 10.200 0 8.500 0 5.500V2Z" fill="currentColor" /><path d="M5 2.600v3.600M5 7.600v1" stroke="var(--card)" strokeWidth="1.400" /></svg>
)

export function Micros({ marks }) {
  if (!marks || !(marks.mcp || marks.a2a || marks.shield)) return null
  return (
    <span className="micros">
      {marks.mcp && <i className="micro mcp" title="Called MCP tools">MCP</i>}
      {marks.a2a && <i className="micro a2a" title="Called another agent over A2A">A2A</i>}
      {marks.shield && <i className={`micro shield ${marks.shield.level}`} role="img" aria-label={`Hardening warning: ${marks.shield.reasons.join('; ')}`}><Shield /></i>}
    </span>
  )
}

// Cards that are being played, focused or drilled into go first, so a cap never
// hides them.
export function groupAgents(cards, wanted, idle) {
  return GROUPS.map(([title, states, most]) => {
    const cap = title === 'Idle' && idle ? idle : most
    const all = cards.filter((a) => states.includes(a.state))
    const first = all.filter((a) => wanted.has(a.name))
    const shown = new Set([...first, ...all.filter((a) => !wanted.has(a.name))].slice(0, Math.max(cap, first.length)))
    return { title, all, list: all.filter((a) => shown.has(a)), total: all.length }
  })
}

export default function Substrate({ pools, groups, slots, tools, now, roles, dimmed, selected, onSelect, onAgent, present, marksFor, legend }) {
  const [open, setOpen] = useState({})
  const [find, setFind] = useState({})
  const story = pools.find((p) => p.slotList)

  const agent = (a, card) => {
    const role = roles.get(a.name)
    const marks = marksFor?.(a.name)
    const since = a.state === 'Suspended' ? a.snapshotAt || a.since || a.lastSeen : a.since || a.lastSeen
    const when = since && new Date(since).getTime() > 0 ? ` ${ago(since, now)}` : ''
    return (
      <button key={a.name} data-agent={a.name} data-state={a.state.toUpperCase()} style={inked(a.name)}
        className={`${card ? 'agent-card' : 'agent-chip'} life-${a.state.toLowerCase()}${role ? ` ${role}` : ''}${dimmed(a.name) ? ' dim' : ''}`}
        title={`${a.name}, ${a.state}${when}${marks?.shield ? `\n${marks.shield.reasons.join('\n')}` : ''}`} onClick={() => onAgent(a.name)}>
        <IdDot name={a.name} /><span className="name">{friendly(a.name, present)}</span>
        {card ? (
          <span className="state">
            <em className="state-badge">{role === 'a2a-callee' ? 'A2A callee' : a.state}</em>
            <Micros marks={marks} />
          </span>
        ) : (
          <>
            <Micros marks={marks} />
            <span className="state">{when.trim().replace(' ago', '') || a.state.toLowerCase()}</span>
          </>
        )}
      </button>
    )
  }

  const slotCount = slots.capacity ? `${num(slots.used)} / ${num(slots.capacity)} slots` : 'slots unknown'
  const free = Math.max(0, slots.capacity - slots.used)

  return (
    <div className="substrate">
      <h4 className="zone-title">Agents<code>Agent Substrate</code></h4>
      {tools}
      <div className="agent-list">
        <div className="pool-list">
          {pools.slice(0, 4).map((p) => (
            <button key={p.key} data-pool={p.key} className={`pool-row${selected?.type === 'pool' && selected.id === p.key ? ' picked' : ''}`} onClick={() => onSelect({ type: 'pool', id: p.key })}
              title={`${p.key}: ${p.slots.known ? `${num(p.slots.used)} of ${num(p.slots.capacity)} slots` : 'capacity unknown'}, ${p.ready}/${p.replicas} workers ready`}>
              <span className={`dot ${p.ready >= p.replicas && p.ready > 0 ? 'ok' : 'bad'}`} />
              <code>{p.namespace} / {p.name}</code>
              <span className="runtime">{p === story || !p.slots.known ? p.runtime : `${num(p.slots.used)}/${num(p.slots.capacity)}`}</span>
            </button>
          ))}
          {pools.length === 0 && <p className="muted">No worker pools match.</p>}
        </div>
        {groups.map((g) => {
          if (!g.total && g.title !== 'Running') return null
          const card = CARDS.has(g.title)
          const expanded = !!open[g.title]
          const needle = (find[g.title] || '').trim().toLowerCase()
          const list = expanded ? g.all.filter((a) => !needle || `${a.namespace || ''}/${a.name}`.toLowerCase().includes(needle)) : g.list
          const word = g.title.toLowerCase()
          return (
            <section key={g.title} className={`group group-${word}`} aria-label={`${g.title} agents`}>
              <h5>{g.title} <b>{g.title === 'Running' ? `· ${slotCount}` : num(g.total)}</b></h5>
              {g.title === 'Running' && slots.capacity > 0 && <CapacityBar used={slots.used} capacity={slots.capacity} />}
              {expanded && <input type="search" className="group-filter" value={find[g.title] || ''} placeholder={`Filter ${word} agents`} aria-label={`Filter ${word} agents`} onChange={(e) => setFind((f) => ({ ...f, [g.title]: e.target.value }))} />}
              <div className={`${card ? 'agent-grid' : 'agent-chips'}${expanded ? ' expanded' : ''}`}>{list.map((a) => agent(a, card))}</div>
              {expanded && !list.length && <p className="none">No {word} agent matches.</p>}
              {expanded ? <button className="link more" onClick={() => setOpen((o) => ({ ...o, [g.title]: false }))}>Show less</button>
                : g.total > g.list.length && <button className="link more" onClick={() => setOpen((o) => ({ ...o, [g.title]: true }))}>+{num(g.total - g.list.length)} more {word} agents</button>}
              {g.title === 'Running' && free > 0 && <p className="free-slots">{num(free)} free {free === 1 ? 'slot' : 'slots'}</p>}
            </section>
          )
        })}
      </div>
      {legend}
    </div>
  )
}
