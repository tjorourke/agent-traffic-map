// The flat view. The Agents column on the left, then agentgateway, the
// destinations and atenet-egress. Every agent's route is always drawn, pale and
// bundled through agentgateway, with dots moving along it. A selection or a step
// picks out its own lines in full; a refused call gets a red cross and is dashed
// from there; one that skipped agentgateway goes round it in amber.
import { useLayoutEffect, useRef, useState } from 'react'
import Substrate, { groupAgents } from './Substrate.jsx'
import Glyph, { ICON_PATHS } from './Icons.jsx'
import { connectors, destOf, geometry } from './flow.js'
import { draw, mesh, rates, trackOf, tracksOf, trunks } from './paths.js'
import Motion from './Motion.jsx'
import Count from './Count.jsx'
import IdDot, { ink, inked } from './Identity.jsx'
import { STAGES, STAGE_CATS, STAGE_NAMES, evidence, route } from './model.js'
import { rounded } from './routes.js'
import { friendly, isBlocked, isTraffic, num } from './lib.js'

const MIN_HEIGHT = 500 // below this the stage scrolls rather than overlap its labels

// The label on the way round agentgateway.
function BypassTag({ tracks, style, onClick, names }) {
  const blocked = tracks.every((t) => t.blocked)
  const mixed = !blocked && tracks.some((t) => t.blocked)
  return (
    <button className={`bypass-tag${blocked ? ' blocked' : ''}${style ? '' : ' inline'}`} style={style} data-bypass-tag onClick={(e) => { e.stopPropagation(); onClick() }}
      title={tracks.map((t) => `${t.agent} → ${t.target}, ${t.blocked ? 'blocked' : 'let through'} by atenet-egress`).join('\n')}>
      <Glyph name="bypass" size={16} /><b>Bypassed agentgateway</b>
      <span>{names ? `${tracks.map((t) => `${t.agent} → ${t.target}`).join(', ')}: ` : ''}{blocked ? 'blocked' : mixed ? 'some blocked' : 'let through'}</span>
    </button>
  )
}

const TO = { mcp: 'MCP', a2a: 'A2A', llm: 'LLM', allow: 'egress', block: 'egress' }

// Who each coloured path belongs to, while any is drawn.
function Legend({ tracks, present }) {
  const by = new Map()
  for (const t of [...tracks].reverse()) by.set(t.agent, [...(by.get(t.agent) || []), t])
  return (
    <div className="legend" data-legend role="note" aria-label="Path colours">
      <ul>
        {[...by].map(([name, list]) => (
          <li key={name} className={by.size < 3 || list.some((t) => t.current) ? 'now' : ''}><IdDot name={name} /><b>{friendly(name, present)}</b><span>{[...new Set(list.map((t) => TO[t.dest]))].filter(Boolean).join(', ')}</span></li>
        ))}
      </ul>
      {(tracks.some((t) => t.blocked && !t.bypass) || tracks.some((t) => t.bypass)) && (
        <p>
          {tracks.some((t) => t.blocked && !t.bypass) && <span><i className="key denied">✕</i>denied, dashed from there</span>}
          {tracks.some((t) => t.bypass && !t.blocked) && <span><i className="key let" />bypass, let through</span>}
          {tracks.some((t) => t.bypass && t.blocked) && <span><i className="key held" />bypass, blocked</span>}
        </p>
      )}
    </div>
  )
}

const NODES = {
  auth: [STAGE_NAMES.auth, 'auth'], inject: [STAGE_NAMES.inject, 'inject'], guard: [STAGE_NAMES.guard, 'guard'],
  mcp: ['MCP tools', 'mcp'], a2a: ['A2A agents', 'a2a'], llm: ['LLMs', 'llm'],
  allow: ['Egress allowed', 'allow'], block: ['Egress blocked', 'block'], ext: ['External APIs', 'ext'],
}
// The identity services, shown as chips inside the stage where each one acts.
const CHIPS = { auth: ['idp', 'kc'], inject: ['provider'] }
const CHIP = {
  idp: ['workload-issuer', 'verified', 'Workload identity verified'],
  kc: ['sign-in-issuer', 'verified', 'Sign-ins verified against Keycloak'],
  provider: ['k8s-credential-provider', 'issued', 'Short-lived credentials issued'],
}
const ZONES = [
  { id: 'gateway', title: 'Gateway', component: 'agentgateway', nodes: ['auth', 'inject', 'guard'] },
  { id: 'dest', title: 'Destinations', nodes: ['mcp', 'a2a', 'llm'] },
  { id: 'egress', title: 'Egress', component: 'atenet-egress', nodes: ['allow', 'block', 'ext'] },
]
const DESTS = new Set(['mcp', 'a2a', 'llm'])
const WIRE_OF = { auth: 'gw', inject: 'gw', guard: 'gw', idp: 'gw', kc: 'gw', provider: 'gw', mcp: 'mcp', a2a: 'a2a', llm: 'llm', allow: 'allow', block: 'block', ext: 'ext' }

function useSize() {
  const ref = useRef(null)
  const [size, set] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    const measure = () => set((old) => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      return old.w === next.w && old.h === next.h ? old : next
    })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => ro.disconnect()
  }, [])
  return [ref, size]
}

const counts = (events) => {
  const seen = new Map()
  for (const e of events) seen.set(e.target, (seen.get(e.target) || 0) + 1)
  return [...seen].sort((a, b) => b[1] - a[1])
}

// Every component and connector one agent's events went through.
function pathOf(events, snap) {
  const nodes = new Set()
  const wires = new Set()
  for (const e of events) {
    const dest = destOf(e)
    if (!dest) continue
    if (e.issuer) nodes.add(e.issuerType === 'signin' ? 'kc' : 'idp')
    if (e.flowType === 'cred') nodes.add('provider')
    if (dest === 'allow' || dest === 'block') {
      nodes.add(dest); wires.add(dest)
      if (route(e).nodes.includes('ext')) { nodes.add('ext'); wires.add('ext') }
      continue
    }
    wires.add('gw')
    if (DESTS.has(dest)) { nodes.add(dest); wires.add(dest) }
  }
  for (const stage of evidence(events, snap).on) nodes.add(stage)
  for (const [stage, chips] of Object.entries(CHIPS)) if (chips.some((c) => nodes.has(c))) nodes.add(stage)
  return { nodes, wires }
}

// Where the Running section of the column starts and ends on the stage.
function useRunning(stage) {
  const [span, set] = useState([null, null])
  useLayoutEffect(() => {
    const group = stage.current?.querySelector('.group-running')
    if (!group) return
    const base = stage.current.getBoundingClientRect()
    const r = group.getBoundingClientRect()
    const next = [Math.round(r.top - base.top), Math.round(Math.min(r.bottom - base.top, base.height - 8))]
    if (next[0] !== span[0] || next[1] !== span[1]) set(next)
  })
  return span
}

// Where each agent's line leaves the Agents panel: straight out of a card that
// ends the row, or under its neighbour through the gap between rows. An agent
// scrolled out of sight leaves from the edge of the list nearest to it.
function useLeads(stage, names) {
  const [leads, set] = useState({ key: '', map: new Map() })
  const [, bump] = useState(0)
  useLayoutEffect(() => {
    const el = stage.current
    const list = el?.querySelector('.agent-list')
    if (!list) return
    const base = el.getBoundingClientRect()
    const view = list.getBoundingClientRect()
    const map = new Map()
    for (const name of names) {
      const card = el.querySelector(`[data-agent="${CSS.escape(name)}"]`)
      if (!card) { map.set(name, { y: Math.round(view.top - base.top + 10), pts: null }); continue }
      const r = card.getBoundingClientRect()
      const near = card.classList.contains('agent-card') && [...card.parentElement.children].some((o) => { const b = o.getBoundingClientRect(); return b.left >= r.right && b.top < r.bottom && b.bottom > r.top })
      const y = near ? r.bottom + 4 : r.top + r.height / 2
      const seen = y > view.top + 2 && y < view.bottom - 2
      const at = Math.round(Math.min(view.bottom - 4, Math.max(view.top + 4, y)) - base.top)
      const x = Math.round(r.right - base.left)
      map.set(name, { y: at, pts: !seen ? null : near ? [[x - 16, Math.round(r.bottom - base.top)], [x - 16, at], [0, at]] : [[x, at], [0, at]] })
    }
    const key = JSON.stringify([...map])
    if (key !== leads.key) set({ key, map })
  })
  useLayoutEffect(() => {
    const list = stage.current?.querySelector('.agent-list')
    if (!list) return undefined
    const moved = () => bump((n) => n + 1)
    list.addEventListener('scroll', moved, { passive: true })
    return () => list.removeEventListener('scroll', moved)
  })
  return leads.map
}

export default function LiveFlow({ view, snap, quiet, selected, onSelect, onAgent, present, step, events, windowLabel, cards, slots, tools, now: clockNow, focus, drill, marksFor, capture, tokens, onServer, keyNote, trail, bypass, onBypass, scale = 1, roomy, stepping, known, live, motion, pulse }) {
  const [ref, { w, h: room }] = useSize()
  const wide = w >= 860
  const h = Math.max(room, MIN_HEIGHT)
  const g = geometry(w, h, roomy, !tokens.summary.total.total)
  const k = scale
  const stageRef = useRef(null)
  const running = useRunning(stageRef)

  // The step being played (or the newest live event), picked out by default.
  const beat = !focus && !drill ? step : null
  // Lines picked out in full: the focused agent's, the selection's, or the step
  // being replayed. Everything else is the pale mesh underneath.
  const own = beat && stepping && trail.now ? trackOf(trail.now, snap) : null
  const tracks = (bypass ? [trackOf(bypass, snap)]
    : focus ? tracksOf(focus.events, snap)
      : drill ? tracksOf(drill.events, snap, { agents: 16, each: 3 })
        : own ? [{ ...own, current: true }] : []).filter(Boolean)
  const picking = !!(bypass || focus || drill)
  const strands = mesh(known, snap, live ? Date.now() : clockNow)
  const spaces = new Map(snap.agents.map((a) => [a.name, a.namespace]))
  const spaceOf = (name) => spaces.get(name) || 'other'
  // The agent whose path is drawn is kept in sight, once for each new one.
  const front = bypass?.actor || focus?.name || own?.agent || ''
  useLayoutEffect(() => {
    const el = stageRef.current?.querySelector('.agent-list')
    const card = front && el?.querySelector(`[data-agent="${CSS.escape(front)}"]`)
    if (!card || !wide) return
    const [v, r] = [el.getBoundingClientRect(), card.getBoundingClientRect()]
    if (r.bottom > v.bottom - 10) el.scrollTop += r.bottom - v.bottom + 14
    else if (r.top < v.top + 6) el.scrollTop -= v.top - r.top + 10
  }, [front, wide])
  const leads = useLeads(stageRef, [...new Set([...tracks, ...strands].map((t) => t.agent))])
  const lines = wide ? draw(tracks, g, leads, { spaceOf }) : []
  const agentsInMesh = new Set(strands.map((t) => t.agent)).size
  const pale = wide ? draw(strands, g, leads, { spaceOf, gap: Math.min(2.2, 18 / Math.max(1, agentsInMesh)) }) : []
  const bands = wide ? trunks(pale, g) : []
  const rate = rates(strands, live)
  const skipped = [...tracks, ...strands.filter((t) => t.bypass && !tracks.some((x) => x.key === t.key))].filter((t) => t.bypass)

  const stepCallee = beat?.dest === 'a2a' ? beat.target : ''
  const gwStep = !!beat && Object.keys(beat.stages).length > 0

  const wanted = new Set([beat?.agent, stepCallee, ...(focus ? [focus.name, ...focus.callees.map((c) => c.name)] : []), ...(drill?.agents || [])])
  // In a skin the idle list runs to the foot of the column.
  const rows = (states) => cards.filter((a) => states.includes(a.state)).length
  const spare = h - 260 - Math.min(4, view.pools.length) * 34 - Math.ceil(rows(['Running']) / 2) * 76 - Math.min(5, rows(['Suspended'])) * 33 - (tracks.length ? 90 : 0) - 70
  const groups = groupAgents(cards, wanted, roomy && wide ? Math.max(4, Math.floor(spare / 33)) : 0)

  // Every card off the step or selection fades.
  const roles = new Map()
  if (focus) {
    for (const c of focus.callees) roles.set(c.name, 'a2a-callee')
    roles.set(focus.name, 'focused')
  } else if (drill?.levels) for (const [n, level] of drill.levels) roles.set(n, `audit-${level}`)
  else if (drill?.callees) for (const n of drill.callees) roles.set(n, 'a2a-callee')
  else if (beat) {
    if (stepCallee) roles.set(stepCallee, 'step-target')
    if (beat.agent) roles.set(beat.agent, beat.outcome === 'blocked' ? 'step refused' : 'step')
  }
  const dimmed = (name) => (focus || beat ? !roles.has(name) : drill ? !drill.agents.has(name) : false)

  // The step's own components: the gateway rows it went through, its chip and its end.
  const onStep = new Set()
  if (beat) {
    for (const s of Object.keys(beat.stages)) onStep.add(s)
    if (DESTS.has(beat.dest) && beat.outcome !== 'blocked') onStep.add(beat.dest)
    if (beat.dest === 'idp' || beat.dest === 'kc' || beat.dest === 'provider') onStep.add(beat.dest)
    if (beat.dest === 'allow' || beat.dest === 'block') onStep.add(beat.dest)
    if (beat.bypass && beat.outcome !== 'blocked') onStep.add(beat.bypass)
    if (beat.dest === 'allow' && beat.external) onStep.add('ext')
  }

  const mine = focus ? focus.events.filter(isTraffic) : null
  const scope = mine || events
  const used = focus ? pathOf(mine, snap) : null
  const lit = new Set(used ? used.wires : drill ? drill.nodes.map((n) => WIRE_OF[n]).filter(Boolean) : [])
  if (drill && drill.nodes.some((n) => DESTS.has(n))) lit.add('gw')

  const moves = (t, state, pace) => ({
    'data-mv': `${state}:${t.key}`, 'data-rate': pace, 'data-state': state, 'data-who': t.agent, 'data-targets': [...(t.targets || [t.target])].join('|'),
    'data-deny': t.blocked ? '1' : undefined, 'data-reply': !t.blocked && ['mcp', 'llm', 'a2a'].includes(t.dest) ? '1' : undefined,
    'data-hit': t.dest === 'mcp' && !t.blocked && !t.bypass ? `[data-target="${CSS.escape(t.target)}"]` : ['llm', 'a2a'].includes(t.dest) && !t.blocked ? `[data-node="${t.dest}"]` : undefined,
  })

  const listScroll = useRef(new Map())
  // Bring the step's target into view inside its box, without moving the page.
  useLayoutEffect(() => {
    for (const el of listScroll.current.values()) {
      const at = el?.querySelector('.at')
      if (!at) continue
      const top = at.offsetTop - el.offsetTop
      if (top < el.scrollTop || top + at.offsetHeight + 16 > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top - el.clientHeight / 2)
    }
  })
  const list = (id, rows) => (
    <span className="dlist" ref={(el) => (el ? listScroll.current.set(id, el) : listScroll.current.delete(id))}>
      {rows.map((r) => <small key={r.key} className={r.cls || ''} data-target={r.target} {...(r.open ? { role: 'button', tabIndex: 0, title: r.cls.startsWith('direct') ? `${r.target}: called without agentgateway` : `Agents that used ${r.target}`, onClick: (ev) => { ev.stopPropagation(); r.open() }, onKeyDown: (ev) => ev.key === 'Enter' && r.open() } : {})}>{r.who && <IdDot name={r.who} />}<span>{r.label}</span>{r.value && <Count value={r.value} />}</small>)}
    </span>
  )

  // The policies configured at one gateway check. On a step, the ones its record
  // names carry the verdict; the rest of a refusing check stay unmarked, because
  // the record does not say whether they ran.
  const policyRows = (id) => {
    const all = [...new Map(snap.policies.filter((p) => STAGE_CATS[id].includes(p.category)).map((p) => [p.name, p.category]))]
    const state = beat?.stages[id]
    const verdict = (name) => (!state || !beat.policies?.includes(name) ? '' : state === 'stop' ? (name === beat.policy ? 'stop' : '') : 'pass')
    const rows = all.map(([name, category]) => ({ name, category, v: verdict(name) })).sort((a, b) => !!b.v - !!a.v)
    const space = (g.nodes[id].h - 40 * k - (CHIPS[id] ? 30 * k : 0) - (id === 'inject' && keyNote ? 22 * k : 0)) / (21 * k)
    // A skin's wide card lists its policies in columns, so the room is used.
    const columns = roomy && wide ? Math.max(1, Math.min(3, Math.floor((g.nodes[id].w - 24) / (230 * k)))) : 1
    const fits = wide ? Math.floor(space - (roomy && columns === 1 ? 0.35 : 0)) * columns : 3
    const shown = rows.length > fits ? rows.slice(0, Math.max(1, fits - 1)) : rows
    if (state === 'stop') {
      return (
        <span className="refusal">
          <code>{beat.policy}</code><b>{beat.reason}</b>
        </span>
      )
    }
    if (fits < 1) return null
    if (!rows.length) return <small className="stage-note">no policy attached</small>
    return (
      <span className="policylist" style={!wide ? undefined : columns > 1 ? { display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, columnGap: 18 }
        : { rowGap: Math.max(0, Math.min(8, ((space - shown.length) * 21 * k) / (shown.length + 1))) }}>
        {shown.map((p) => <small key={p.name} data-policy={p.name} className={p.v}><code>{p.name}</code><i>{p.v === 'pass' ? '✓' : p.category === STAGE_NAMES[id] ? '' : p.category}</i></small>)}
        {rows.length > shown.length && fits > 1 && <small className="rest">+{num(rows.length - shown.length)} more {rows.length - shown.length === 1 ? 'policy' : 'policies'}</small>}
      </span>
    )
  }

  const target = (id) => (beat && beat.dest === id ? beat.target : '')
  const named = (name, id, value) => ({ key: name, target: name, label: friendly(name.replace(/^mcp-/, ''), present), value,
    cls: `${name === target(id) || name === drill?.server ? 'at' : ''}${id === 'mcp' ? ' server' : ''}`, open: id === 'mcp' ? () => onServer(name) : undefined })

  const body = (id) => {
    const here = scope.filter((e) => (id === 'allow' || id === 'block' ? destOf(e) === id : route(e).nodes.includes(id) && (mine ? destOf(e) === id || id === 'ext' : true)))
    if (STAGES.includes(id)) return policyRows(id)
    if (g.short && wide && (id === 'allow' || id === 'block')) return null
    if (id === 'allow' || id === 'block') return here.length ? <small>{num(here.length)} {id === 'block' ? 'blocked' : 'allowed'}<span className="window-label"> · {windowLabel}</span></small> : roomy ? <small>none in view</small> : null
    if (id === 'ext') return here.length ? <small>{num(here.length)} external {here.length === 1 ? 'call' : 'calls'}</small> : roomy ? <small>none in view</small> : null
    const called = counts(here)
    const known = mine ? [] : id === 'mcp' ? snap.mcpServers.map((t) => t.name) : id === 'llm' ? snap.llmBackends.map((t) => t.name) : []
    const n = new Map(called)
    // Hosts this kind of call went to straight, past agentgateway.
    const direct = counts([...scope, ...(bypass ? [bypass] : [])].filter((e) => e.bypass === id))
      .map(([host, times]) => ({ key: `direct:${host}`, target: host, label: host, value: `direct ×${num(bypass?.count > 1 ? bypass.count : times)}`, cls: `direct${beat?.bypass === id && beat.target === host ? ' at' : ''}`, open: onBypass }))
    // Exact call counts for MCP and A2A; tokens belong to model calls only.
    const rows = [...new Set([...called.map((x) => x[0]), ...known, ...(target(id) ? [target(id)] : [])])].sort()
      .map((name) => named(name, id, n.get(name) ? `×${num(n.get(name))}` : ''))
    if (id !== 'llm') return rows.length + direct.length ? list(id, [...direct, ...rows]) : <small>{mine ? 'not used by this agent' : 'none in view'}</small>
    const t = focus ? tokens.ofAgent(focus.name) : tokens.summary
    const totals = focus
      ? [{ key: 'agent', label: focus.name, value: `${num(t.total.total)} tok`, cls: 'ns' }]
      : t.namespaces.map((x) => ({ key: `ns:${x.namespace}`, label: `${x.namespace || 'unknown namespace'} total`, value: `${num(x.total)} tok`, cls: 'ns' }))
    const agents = focus ? [] : t.agents.map((x) => ({ key: `a:${x.namespace}/${x.agent}`, target: x.agent, who: x.agent, label: friendly(x.agent, present), value: `${num(x.total)} tok`, cls: beat?.dest === 'llm' && x.agent === beat.agent ? 'at who' : 'who' }))
    const all = [...direct, ...(t.total.total ? totals : []), ...rows, ...(t.total.total ? agents : [])]
    return all.length ? list(id, all) : <small>{tokens.note || 'no model call in view'}</small>
  }

  const tally = (id) => scope.filter((e) => (id === 'provider' ? e.flowType === 'cred' : e.issuer && (e.issuerType === 'signin') === (id === 'kc'))).length
  const pick = (id) => (ev) => { ev.stopPropagation(); onSelect({ type: 'node', id }) }
  const marks = (id) => {
    const on = drill?.nodes.includes(id)
    const faded = focus ? !used.nodes.has(id) : drill ? !on : beat ? !onStep.has(id) : false
    const active = beat && onStep.has(id) ? ` step-on${beat.stages[id] === 'stop' || (id === 'block' && beat.dest === 'block') ? ' refused' : ''}` : ''
    return `${used?.nodes.has(id) ? ' used' : ''}${on ? ' on' : ''}${faded ? ' dim' : ''}${active}`
  }

  const chip = (id) => {
    const [name, unit, title] = CHIP[id]
    const n = tally(id)
    return (
      <button key={id} data-node={id} className={`idchip${beat && CHIPS.auth.concat(CHIPS.inject).includes(id) ? (beat.dest === id ? ' step-on' : '') : ''}${used?.nodes.has(id) ? ' used' : ''}${drill?.nodes.includes(id) ? ' on' : ''}`} aria-pressed={!!drill?.nodes.includes(id)} title={`${title} (${windowLabel})`} onClick={pick(id)}>
        <Glyph name={id} size={15} /><code>{name}</code>{n > 0 && <small>{num(n)} {unit}</small>}
      </button>
    )
  }

  const station = (id) => {
    const [title, glyph] = NODES[id]
    const b = g.nodes[id]
    const status = capture?.[id]
    const mark = beat?.stages[id]
    const skipped = STAGES.includes(id) && !mark && (gwStep || beat?.dest === 'allow' || beat?.dest === 'block')
    return (
      <div key={id} data-node={id} className={`station st-${id}${marks(id)}`}
        style={wide ? { left: b.x, top: b.y, width: b.w, height: b.h } : undefined} onClick={pick(id)}>
        <button className="card-head" aria-pressed={!!drill?.nodes.includes(id)}>
          {!STAGES.includes(id) && <Glyph name={glyph} size={18} />}<b>{title}</b>
          {status && <em className={`capture ${status.tone}`} title={status.title} aria-label={status.text}>{status.text.slice(0, 1)}<span>{status.text.slice(1)}</span></em>}
          {mark && <em className={`tickmark ${mark}`} aria-label={mark === 'pass' ? 'passed' : 'refused'}>{mark === 'pass' ? 'Passed' : 'Denied'}</em>}
          {skipped && <em className="skipped">{gwStep ? 'Not needed' : 'Not on this path'}</em>}
        </button>
        <span className="card-body">
          {CHIPS[id] && <span className="idchips">{CHIPS[id].map(chip)}</span>}
          {id === 'inject' && keyNote && <small className="keynote" title={keyNote.title}>{keyNote.text}</small>}
          {body(id)}
        </span>
      </div>
    )
  }

  const legend = picking && tracks.length > 0 && <Legend tracks={tracks} present={present} />
  const title = (z) => (z.id === 'gateway'
    ? <h4 className="zone-title"><Glyph name="guard" size={24} /><code>{z.component}</code><span>{z.title}</span></h4>
    : <h4 className="zone-title">{z.title}{z.component && <code>{z.component}</code>}</h4>)

  const column = (
    <Substrate pools={view.pools} groups={groups} slots={slots} tools={tools} now={clockNow} roles={roles} dimmed={dimmed}
      selected={selected} onSelect={onSelect} onAgent={onAgent} present={present} marksFor={marksFor} legend={legend} />
  )

  const { junction, ...wires } = wide ? connectors(g, running) : {}
  // From a check on the rail across to its card.
  const stub = (id) => `M${g.rail.x},${g.nodes[id].cy}H${g.nodes[id].x}`
  // The plain connectors show the layout while nothing is drawn over them.
  const busy = tracks.length > 0 || strands.length > 0
  const painted = Object.entries(wires).filter(([id]) => !busy || !['gw', 'allow', 'block'].includes(id)).sort((a, b) => lit.has(a[0]) - lit.has(b[0]))
  const label = (id, text, cls = '') => (
    <span className={`wire-label ${cls}`} style={{ left: g.zones.egress.x + 10, top: wires[id].y - 13 }}>{text}</span>
  )

  return (
    <div ref={ref} className={`liveflow${wide ? ' wide' : ''}${quiet ? ' quiet' : ''}${focus ? ' focusing' : ''}${beat ? ' stepping' : ''}`}>
      {wide ? (
        <div ref={stageRef} className={`stage${w < 1180 || h < 600 ? ' compact' : ''}${w < 1020 ? ' tight' : ''}${g.short ? ' short' : ''}`} style={{ height: h }}>
          {ZONES.map((z) => {
            const b = g.zones[z.id]
            return (
              <section key={z.id} className={`zone zone-${z.id}`} style={{ left: b.x, top: b.y, width: b.w, height: b.h }}>
                {title(z)}
              </section>
            )
          })}
          <section className={`zone zone-substrate${drill?.nodes.includes('substrate') ? ' on' : ''}`} style={{ left: g.zones.substrate.x, top: g.zones.substrate.y, width: g.zones.substrate.w, height: g.zones.substrate.h }}>
            {column}
          </section>
          <svg className="wires" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
            <defs>
              <marker id="head-wire" markerUnits="userSpaceOnUse" markerWidth="7" markerHeight="7" viewBox="0 0 10 10" refX="9" refY="5" orient="auto"><path className="head-wire" d="M0 0L10 5L0 10z" /></marker>
              <marker id="head-track" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" viewBox="0 0 10 10" refX="9" refY="5" orient="auto"><path fill="context-stroke" d="M0 0L10 5L0 10z" /></marker>
            </defs>
            <path className="rail-track" d={`M${g.rail.x},${g.nodes.auth.cy}V${g.nodes.guard.cy}`} />
            {STAGES.map((id) => <path key={id} className="rail-track" d={stub(id)} />)}
            {painted.map(([id, wire]) => (
              <g key={id} data-wire={id} className={`wire${busy ? ' dim' : ''}`}>
                <path className="line" d={wire.d} markerEnd={id === 'block' ? undefined : 'url(#head-wire)'} />
              </g>
            ))}
            {!busy && <circle className="junction" cx={junction.x} cy={junction.y} r="2.5" />}
            <g className={`mesh${picking ? ' muted-mesh' : own ? ' behind' : ''}`}>
              {bands.map((b) => <path key={b.key} data-trunk={b.key} className="trunk" d={b.d} style={{ strokeWidth: b.width }} />)}
              {pale.map((t) => (
                <g key={t.key} data-strand={t.agent} data-dest={t.dest} className={t.bypass ? 'strand bypass' : 'strand'} style={inked(t.agent)}>
                  <path className="line" d={t.solid} {...moves(t, picking ? 'lo' : '', rate.get(t.key))} />
                </g>
              ))}
            </g>
            {lines.map((t) => (
              <g key={t.key} data-track={t.agent} data-dest={t.dest} data-bypass={t.bypass || undefined} style={inked(t.agent)}
                className={`track${t.current ? ' step-path' : ''}${t.blocked ? ' refused' : ''}${t.bypass ? ' bypass' : ''}`}>
                <path data-step-wire={t.current ? 'main' : undefined} className="line" d={t.solid} markerEnd={t.arrow ? 'url(#head-track)' : undefined} {...moves(t, 'hi', 0.8)} />
                {t.after && <path className="line after" d={t.after} />}
                <circle className="port" cx={t.port[0]} cy={t.port[1]} r="3.5" />
                {t.cross && !(t.current && !t.bypass) && <g className="deny" transform={`translate(${t.cross})`}><circle r="6" /><path d="M-2.300,-2.300L2.300,2.300M2.300,-2.300L-2.300,2.300" /></g>}
              </g>
            ))}
            {STAGES.map((id) => {
              const mark = beat?.stages[id]
              const on = drill?.nodes.includes(id) || used?.nodes.has(id)
              const quietly = !mark && !on && (beat || focus || drill)
              return (
                <g key={id} className={`check${mark ? ` ${mark}` : ''}${on ? ' on' : ''}${quietly ? ' quiet' : ''}`} data-check-stage={id} transform={`translate(${g.rail.x},${g.nodes[id].cy})`}>
                  <circle r="7" />
                  {mark ? <path d={mark === 'pass' ? 'M-3,.3l2,2L3,-2' : 'M-2.500,-2.500L2.500,2.500M2.500,-2.500L-2.500,2.500'} /> : <path className="glyph" transform="scale(.4) translate(-12,-12)" d={ICON_PATHS[id]} />}
                </g>
              )
            })}
            {beat?.dest === 'block' && !beat.bypass && (
              <g className="check stop" transform={`translate(${g.rail.x},${g.nodes.block.cy})`}>
                <circle r="7" /><path d="M-2.500,-2.500L2.500,2.500M2.500,-2.500L-2.500,2.500" />
              </g>
            )}
          </svg>
          <svg className="leads" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
            {[...new Map(pale.map((t) => [t.agent, t])).values()].map((t) => { const p = leads.get(t.agent)?.pts; return p && <path key={t.agent} className={`mesh-lead${picking ? ' lo' : ''}`} style={inked(t.agent)} d={rounded([...p.slice(0, -1), [g.zones.substrate.r, p.at(-1)[1]]], 4)} /> })}
            {lines.map((t) => { const p = leads.get(t.agent)?.pts; return p && <path key={t.key} style={inked(t.agent)} d={rounded([...p.slice(0, -1), [g.zones.substrate.r, p.at(-1)[1]]], 4)} /> })}
          </svg>
          <Motion root={stageRef} on={motion} slow={present} events={pulse.events} beat={pulse.beat} />
          <div className="stations">{Object.keys(NODES).map(station)}</div>
          {skipped.length > 0 && <BypassTag tracks={skipped} style={{ left: g.zones.gateway.x + 5, top: g.corridor }} onClick={onBypass} />}
          {!busy && label('allow', 'egress')}
          {!busy && label('block', 'blocked')}
        </div>
      ) : (
        <>
          <section className="zone zone-substrate">{column}</section>
          {skipped.length > 0 && <BypassTag tracks={skipped} onClick={onBypass} names />}
          {ZONES.map((z) => (
            <section key={z.id} className={`zone zone-${z.id}`}>
              {title(z)}
              <div className="stations">{z.nodes.map(station)}</div>
            </section>
          ))}
        </>
      )}
    </div>
  )
}
