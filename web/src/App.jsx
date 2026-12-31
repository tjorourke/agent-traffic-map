import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import LiveFlow from './LiveFlow.jsx'
import Dial from './Dial.jsx'
import Dock, { useDock } from './Dock.jsx'
import DrillPanel from './DrillPanel.jsx'
import Dossier from './Dossier.jsx'
import buildDrill from './drill.js'
import Stack from './Stack.jsx'
import FilterBar from './FilterBar.jsx'
import Finder from './Finder.jsx'
import Inspector from './Inspector.jsx'
import { Stream } from './Panels.jsx'
import AgentGrid from './AgentGrid.jsx'
import Telemetry, { around } from './Telemetry.jsx'
import ReplayBar from './ReplayBar.jsx'
import PartyBar from './PartyBar.jsx'
import Caption from './Caption.jsx'
import { beat as beatOf } from './story.js'
import { rowsFromEvents, summarise, useTokens } from './tokens.js'
import usePlayer from './usePlayer.js'
import useFilters from './useFilters.js'
import useElevation from './useElevation.js'
import useParty from './useParty.js'
import { financeSnapshot, priorEvents, pressureHistory, NODE } from './finance.js'
import Hardening from './Hardening.jsx'
import McpAgents from './McpAgents.jsx'
import useActivity, { usesFromEvents } from './activity.js'
import Usage from './Usage.jsx'
import Glyph from './Icons.jsx'
import { register } from './Identity.jsx'
import { SCALE, paint } from './skins.js'
import { useShellBackdrop } from './glass.js'
import { useMedia } from './useMedia.js'
import { asEvent, rowsFrom } from './BypassGrid.jsx'
import { GATEWAY_KEY_NOTE, auditSelection, badges, captureStatus, credentialPosture, gatewayKeyCount, runAudit, serverFor as routeFor, shields } from './audit.js'
import { destOf } from './flow.js'
import { pathAt, stepsFromEvents } from './steps.js'
import { STAGES, matchesSearch, relabel, route, select } from './model.js'
import { api, agentLife, clock, isBlocked, isNoise, isTraffic, num, useTick, visible, HOLDS_SLOT } from './lib.js'

const LIVE_WINDOW = 15000 // how long a live event keeps its stream
const HELD = 1500 // events asked for with each snapshot
// The one window every live figure on screen is counted over.
const WINDOWS = { '15m': 15 * 60e3, '1h': 3600e3, '6h': 6 * 3600e3, '24h': 24 * 3600e3, '7d': 7 * 24 * 3600e3 }
const BASE_TABS = [['activity', 'Activity'], ['events', 'Events'], ['agents', 'Agents'], ['usage', 'Usage & Coverage'], ['telemetry', 'Telemetry'], ['hardening', 'Hardening']]

// A new key, so a theme saved before light became the default does not stick.
const THEME_KEY = 'afv-theme2'
const storedTheme = () => { try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light' } catch { return 'light' } }
const hashAgent = () => new URLSearchParams(window.location.hash.slice(1)).get('agent') || ''

function useLive() {
  const [snap, setSnap] = useState(null)
  const [error, setError] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [arrivals, setArrivals] = useState([])

  useEffect(() => {
    let stop = false
    const load = () => api(`/api/snapshot?limit=${HELD}`)
      .then((s) => { if (!stop) { setSnap(s); setError('') } })
      .catch((e) => !stop && setError(e.message))
    load()
    const t = setInterval(load, 3000)
    const es = new EventSource('/api/events')
    es.addEventListener('hello', () => setStreaming(true))
    es.onerror = () => setStreaming(false)
    es.addEventListener('flow', (m) => {
      const e = JSON.parse(m.data)
      setArrivals((a) => [...a.slice(-199), { ...e, at: Date.now() }])
    })
    return () => { stop = true; clearInterval(t); es.close() }
  }, [])
  return { snap, error, streaming, arrivals }
}

const Icon = ({ d }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <path d={d} />
  </svg>
)
const ICONS = {
  replay: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4M10 9l5 3-5 3Z',
  motion: 'M3 7h9M3 12h13M3 17h7M18 7h.01M20 12h.01M15 17h.01',
  present: 'M3 4h18v12H3zM12 16v4M8 21h8',
}

// The home page this is drawn inside. It holds the header: the mode, the view and the theme.
const shell = window.parent !== window ? window.parent : null
const params = new URLSearchParams(window.location.search)
const hhmm = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '--:--')
const storedRaise = () => {
  try {
    const r = JSON.parse(localStorage.getItem('afv-raise'))
    return Array.isArray(r) && r.length === 3 && r.every(Number.isFinite) ? r : [0, 0, 0]
  } catch { return [0, 0, 0] }
}
const unique = (events) => [...new Map(events.map((e) => [e.id, e])).values()]

// The worker pool an agent is bound to, or was last placed on.
const poolIn = (snap) => (name) => {
  const bound = snap?.agents.find((a) => a.name === name)?.pool
  if (bound) return bound
  const p = snap?.pools.find((x) => [...(x.using || []), ...(x.recent || [])].some((s) => s.agent === name))
  return p ? `${p.namespace}/${p.name}` : ''
}

// The hop a span belongs to, or the last one that started before it.
function stepOfSpan(steps, spans, spanId) {
  const i = steps.findIndex((s) => s.spanIds.includes(spanId))
  if (i >= 0) return i
  const span = spans.find((s) => s.spanId === spanId)
  return span ? Math.max(0, steps.findLastIndex((s) => new Date(s.ts).getTime() <= span.startMs)) : 0
}

// The components an event passed through, as the exploded view names them.
function refsOf(e) {
  const me = `agent:${e.actor}`
  const dest = destOf(e)
  if (dest === 'mcp' || dest === 'llm' || dest === 'a2a') return [me, 'auth', ...(dest === 'llm' && !e.unguarded ? ['guard'] : []), `${dest}:${e.target}`]
  if (dest === 'guard' || dest === 'inject') return [me, 'auth', dest]
  return [me, dest]
}

// Where a call refused at agentgateway was going.
const afterOf = (e) => (e && isBlocked(e) && !e.bypass && !e.hop.startsWith('sandbox>') && ['mcp', 'llm', 'a2a'].includes(e.flowType) ? `${e.flowType}:${e.target}` : '')

const STATE_OF_STEP = { starting: 'Starting', resuming: 'Resuming', resumed: 'Running', snapshotting: 'Snapshotting', suspended: 'Suspended', created: 'Suspended', deleted: 'Idle', triggered: 'Resuming' }

// Everything known about one agent: its events, its hops this session, who it
// called and who called it over A2A, and the states it has passed through.
function focusOn(name, { history, card, stateOf, steps, index, party }) {
  const mine = history.filter((e) => e.actor === name && isTraffic(e))
  const woke = history.findLastIndex((e) => e.actor === name && (e.lifecycle === 'starting' || e.lifecycle === 'resuming' || e.lifecycle === 'resumed'))
  const session = woke < 0 ? [] : history.slice(woke).filter((e) => e.actor === name && isTraffic(e))
  const hops = (session.length ? session : mine).slice(-10)
  const calls = history.filter((e) => e.flowType === 'a2a')
  const peers = (list) => [...new Set(list)].filter((n) => n !== name).map((n) => ({ name: n, state: stateOf(n) }))
  const timeline = []
  if (party) {
    for (const s of steps.slice(0, index + 1)) {
      const { state, since } = s.sim.life[name] || {}
      if (state && timeline.at(-1)?.state !== state) timeline.push({ state, ts: since })
    }
  } else {
    for (const e of history) {
      const state = e.actor === name && STATE_OF_STEP[e.lifecycle || /sandbox (suspended|resumed|created|deleted)$/.exec(e.detail || '')?.[1]]
      if (state) timeline.push({ state, ts: e.ts })
    }
  }
  return {
    name, card, state: card?.state || 'Idle', since: card?.since || timeline.at(-1)?.ts, hops, timeline,
    events: history.filter((e) => e.actor === name),
    callees: peers(calls.filter((e) => e.actor === name).map((e) => e.target)),
    callers: peers(calls.filter((e) => e.target === name).map((e) => e.actor)),
  }
}

const GRID_TABS = new Set(['hardening', 'mcp'])
const selectionOpen = (drill, server, check, tab) => !!drill || (!!server && tab === 'mcp') || (!!check && tab === 'hardening')

const NARROW = '(max-width: 1179px)' // no room for the dock beside the canvas
function useNarrow() {
  const [narrow, set] = useState(() => window.matchMedia(NARROW).matches)
  useEffect(() => {
    const m = window.matchMedia(NARROW)
    const change = () => set(m.matches)
    m.addEventListener('change', change)
    return () => m.removeEventListener('change', change)
  }, [])
  return narrow
}

export default function App() {
  const [theme, setTheme] = useState(() => (['light', 'dark'].includes(params.get('theme')) ? params.get('theme') : storedTheme()))
  const [view, setView] = useState(params.get('view') === 'exploded' ? 'exploded' : 'flow')
  const [mode, setMode] = useState(['party', 'replay'].includes(params.get('mode')) ? params.get('mode') : 'live')
  const [selected, setSelected] = useState(null)
  const [focusName, setFocusName] = useState(hashAgent)
  const [drillSel, setDrill] = useState(null)
  const [check, setCheck] = useState('') // the Part 7 check picked in the Hardening tab
  const [server, setServer] = useState('') // the MCP server whose agents are listed
  const [mcpScope, setMcpScope] = useState(null) // the MCP server, and tool, the dock tabs are narrowed to
  const [traceScope, setTraceScope] = useState('') // the trace the Events tab is narrowed to
  const [bypassPick, setBypassPick] = useState(null) // the row picked in the Gateway bypass grid
  const [journey, setJourney] = useState('') // the agent whose past trace is replaying
  const [hideNoise, setHideNoise] = useState(() => { try { return localStorage.getItem('afv-noise') !== 'show' } catch { return true } })
  const [trace, setTrace] = useState(null)
  const [off, setOff] = useState(() => new Set())
  const [raise, setRaise] = useState(storedRaise)
  const [tab, setTabState] = useState(() => (hashAgent() ? 'activity' : 'events'))
  const baseTab = useRef('events')
  const narrow = useNarrow()
  const [dock, setDock] = useDock(narrow)
  const [peek, setPeek] = useState(false) // an empty dock that was opened on purpose
  // Showing a tab opens the dock if it was collapsed.
  const setTab = useCallback((next) => {
    if (BASE_TABS.some(([k]) => k === next) && next !== 'activity') baseTab.current = next
    setTabState(next)
    // A dock moved down for a grid goes back when the grid is left.
    setDock((d) => (d.back && !GRID_TABS.has(next) ? { ...d, pos: d.back, back: undefined, collapsed: false } : d.collapsed ? { ...d, collapsed: false } : d))
  }, [setDock])
  const [menu, setMenu] = useState('')
  const [span, setSpan] = useState('1h')
  const present = false
  const [anim, setAnim] = useState(() => { try { return localStorage.getItem('afv-anim') !== 'off' } catch { return true } })
  const reduced = useMedia('(prefers-reduced-motion: reduce)')
  const motion = !reduced && (anim || present)
  useEffect(() => {
    document.documentElement.dataset.anim = motion ? 'on' : 'off'
  }, [motion])
  useEffect(() => {
    try { localStorage.setItem('afv-anim', anim ? 'on' : 'off') } catch { /* private browsing */ }
  }, [anim])
  const elevation = useElevation(raise)
  const { filters, setFilter, clearFilters } = useFilters()
  const live = useLive()
  useTick(1000)

  // ---- Party: a fixed scenario
  const { steps: partySteps, player: party, scale, setScale } = useParty(mode === 'party')

  // ---- Replay: hops built from a loaded recording
  const [rec, setRec] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [asked, setAsked] = useState(null) // the span that was asked for, and its hop
  const pending = useRef(null)
  const [seek, setSeek] = useState(null)

  // Only the newest replay load may change the page. A mode switch or another
  // selection aborts the one in flight, and its answer or error is ignored.
  const request = useRef({ id: 0, abort: null })
  const cancelLoad = useCallback(() => {
    request.current.abort?.abort()
    request.current = { id: request.current.id + 1, abort: null }
    setLoading(false)
    setSeek(null)
  }, [])
  const newLoad = useCallback(() => {
    cancelLoad()
    const { id } = request.current
    const abort = new AbortController()
    request.current.abort = abort
    setLoadError('')
    return { signal: abort.signal, stale: () => request.current.id !== id }
  }, [cancelLoad])

  const replaySteps = useMemo(() => {
    if (!rec) return []
    const steps = stepsFromEvents(rec.events, rec.spans || [], poolIn(rec.snapshot))
    // Records with no trace ID that joined a trace by sandbox and time belong to it.
    return rec.traceId ? steps.map((s) => ({ ...s, chapter: rec.traceId })) : steps
  }, [rec])
  const replay = usePlayer(replaySteps)
  const startReplay = replay.start

  const show = useCallback((loaded, { spanId, play } = {}) => {
    const next = { ...loaded, events: loaded.events.map(relabel) }
    pending.current = { spanId, play }
    setRec(next)
    setDrill(null)
    setSelected(null)
    setTrace(null)
    setMode('replay')
  }, [])
  useEffect(() => {
    const p = pending.current
    if (!p || !rec) return
    pending.current = null
    const at = p.spanId ? stepOfSpan(replaySteps, rec.spans || [], p.spanId) : 0
    setAsked(p.spanId ? { spanId: p.spanId, index: at } : null)
    startReplay(at, p.play)
  }, [rec, replaySteps, startReplay])

  // Resolves to false when the load was superseded before it could be shown.
  const loadQuery = useCallback(async (q, opts, load) => {
    const next = await api(`/api/telemetry/replay?${q}`, undefined, load.signal)
    if (load.stale()) return false
    if (!next.events.length && !next.spans.length) throw new Error(q.has('spanId') ? 'No trace holds that span ID in the last 7 days.' : 'No telemetry was found for that.')
    show(next, opts)
    return true
  }, [show])

  const loadTrace = useCallback(async ({ spanId, traceId, from, durationMs }, load = newLoad()) => {
    setLoading(true)
    let q
    if (spanId) q = new URLSearchParams({ spanId })
    else if (from) q = around({ trace_id: traceId }, new Date(from).getTime(), new Date(from).getTime() + durationMs, 60000)
    else q = new URLSearchParams({ trace_id: traceId })
    try {
      await loadQuery(q, { spanId, play: !spanId }, load)
    } catch (e) {
      if (load.stale()) return
      setLoadError(e.message)
      setMode('replay')
    }
    if (!load.stale()) setLoading(false)
  }, [loadQuery, newLoad])

  // A shared link opens the trace or span it names.
  useEffect(() => {
    const spanId = params.get('span'); const traceId = params.get('trace')
    if (params.get('mode') === 'replay' && (spanId || traceId)) loadTrace(spanId ? { spanId } : { traceId })
  }, [loadTrace])

  const replayLast = async () => {
    const load = newLoad()
    setLoading(true)
    setMode('replay')
    try {
      let last
      for (const range of ['1h', '24h', '7d']) {
        last = (await api(`/api/telemetry/traces?range=${range}&limit=1&active=1`, undefined, load.signal)).traces[0]
        if (load.stale()) return
        if (last) break
      }
      if (!last) throw new Error('No trace in the last 7 days.')
      await loadTrace({ traceId: last.traceId, from: last.startTime, durationMs: last.durationMs }, load)
    } catch (e) {
      if (load.stale()) return
      setLoadError(e.message)
      setLoading(false)
    }
  }

  const playRecording = async (id) => {
    const load = newLoad()
    try {
      const next = await api('/api/replay/start', { id }, load.signal)
      if (!load.stale()) show(next, { play: true })
    } catch (e) {
      if (!load.stale()) throw e
    }
  }

  const player = mode === 'party' ? party : replay
  const steps = mode === 'party' ? partySteps : mode === 'replay' ? replaySteps : []
  const current = steps[player.index]
  const path = useMemo(() => (mode === 'live' ? null : pathAt(steps, player.index)), [mode, steps, player.index])
  const simulated = mode === 'party'
  const spanId = mode === 'replay' ? (asked && asked.index === player.index ? asked.spanId : current?.spanIds[0]) : undefined

  // ---- what both views draw
  const snap = simulated ? financeSnapshot(scale, partySteps, party.index) : mode === 'replay' ? rec?.snapshot || live.snap : live.snap
  const all = live.snap?.events || []
  const now = mode === 'live' ? Date.now() : new Date(current?.ts || Date.now()).getTime()
  const since = Date.now() - WINDOWS[span]
  // Party opens with the loop before this one already behind it.
  const prior = useMemo(() => priorEvents(partySteps), [partySteps])
  const played = mode === 'live' ? [] : unique(steps.slice(0, player.index + 1).flatMap((s) => s.events))
  const history = mode === 'live' ? all.filter((e) => new Date(e.ts).getTime() >= since)
    : simulated ? [...prior, ...played] : played
  let shown = current?.events || []
  if (mode === 'live') {
    const resolved = new Map(history.map((e) => [e.id, e]))
    // The snapshot resolves a caller's agent once the whole trace has been read, so prefer its copy.
    shown = live.arrivals.filter((e) => Date.now() - e.at < LIVE_WINDOW).map((e) => resolved.get(e.id) || e)
  }
  const quiet = mode === 'live' && shown.length === 0
  if (snap) register(snap.agents, history)
  const model = snap ? select(snap, history, shown.filter((e) => visible(e, off)), filters) : null

  // Held events that do not reach back to the start of the window are said so.
  const clipped = mode === 'live' && all.length >= HELD && new Date(all[0].ts).getTime() > since
  const windowLabel = mode === 'party' ? 'in scenario' : mode === 'replay' ? 'in replay' : clipped ? `since ${hhmm(all[0].ts)}` : `last ${span}`

  const explode = () => { setView('exploded'); elevation.go(1) }
  const flatten = () => elevation.go(0, () => setView('flow'))
  useEffect(() => { if (view === 'exploded') elevation.go(1) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const toggleFlow = (k) => setOff((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n })

  useEffect(() => { paint(theme) }, [theme])
  useEffect(() => {
    try { localStorage.setItem('afv-noise', hideNoise ? 'hide' : 'show') } catch { /* private browsing */ }
  }, [hideNoise])
  useEffect(() => {
    try { localStorage.setItem('afv-raise', JSON.stringify(raise)) } catch { /* private browsing */ }
  }, [raise])

  // The address follows the view, mode and replayed span, and the home page is told, so its header and its own address agree.
  const traceInUrl = mode === 'replay' ? rec?.traceId || current?.events[0]?.traceId : ''
  useEffect(() => {
    const q = new URLSearchParams({ view, mode })
    if (params.has('embed')) q.set('embed', '1')
    if (traceInUrl) q.set('trace', traceInUrl)
    if (traceInUrl && spanId) q.set('span', spanId)
    window.history.replaceState(null, '', `?${q}${focusName ? `#agent=${encodeURIComponent(focusName)}` : ''}`)
    shell?.postMessage({ afui: 'state', view, mode, trace: traceInUrl || '', span: (traceInUrl && spanId) || '' }, window.location.origin)
  }, [view, mode, rec, traceInUrl, spanId, focusName])

  const lookup = useRef(0) // the newest inspector trace lookup
  const onSelect = useCallback((next, stay) => {
    const id = ++lookup.current
    if (next?.type === 'trace') cancelLoad()
    setSelected(next)
    setTrace(null)
    if (!next) { setTabState(baseTab.current); return }
    if (!stay) setTab('inspect')
    if (next.type !== 'trace' || !next.id || mode !== 'live') return
    api(`/api/trace/${next.id}`)
      .then((t) => id === lookup.current && setTrace(t))
      .catch((err) => id === lookup.current && setTrace({ traceId: next.id, events: [], spans: [], note: err.message }))
  }, [mode, cancelLoad, setTab])

  // Outside Live, the inspector follows the trace being played.
  const inspected = selected || (mode !== 'live' && current ? { type: 'trace', id: current.chapter } : null)
  let inspectedTrace = trace
  if (mode !== 'live' && inspected?.type === 'trace') {
    const spans = (rec?.spans || []).filter((s) => mode === 'replay' && s.traceId === inspected.id)
    inspectedTrace = {
      traceId: inspected.id, spans, events: unique([...(simulated ? prior.filter((e) => e.traceId === inspected.id) : []), ...steps.filter((s) => s.chapter === inspected.id).flatMap((s) => s.events)]),
      note: simulated ? 'Simulated events. No spans exist.' : spans.length ? '' : 'No spans are held for this trace.',
    }
  }

  const switchMode = (next) => {
    setJourney('')
    // Live and Party also call off a load asked for from their own drawers.
    if (next !== mode || next !== 'replay') cancelLoad()
    if (next === mode) return
    lookup.current++
    party.setPlaying(false)
    replay.setPlaying(false)
    setMode(next)
    clear()
    setSelected(null)
    setTrace(null)
    setMenu('')
  }

  // From the telemetry drawer and the inspector's agent history.
  const replayTelemetry = async (query, at, keep) => {
    const load = newLoad()
    try {
      if (!await loadQuery(query, { play: !at }, load)) return
    } catch (e) {
      if (load.stale()) return
      throw e
    }
    if (keep) setSelected(keep)
    if (at) setSeek(at)
  }
  useEffect(() => {
    if (!seek || !replaySteps.length || pending.current) return
    let i = seek.eventId ? replaySteps.findIndex((s) => s.events.some((e) => e.id === seek.eventId)) : -1
    if (i < 0) i = replaySteps.findLastIndex((s) => new Date(s.ts).getTime() <= seek.ms)
    replay.seek(Math.max(0, i))
    setSeek(null)
  }, [seek, replaySteps]) // eslint-disable-line react-hooks/exhaustive-deps
  const onPick = (row) => {
    const at = { eventId: row.event?.id, ms: row.end }
    if (mode === 'replay' && rec) { cancelLoad(); setSeek(at); return Promise.resolve() }
    const traceId = row.span?.traceId || row.event?.traceId
    return replayTelemetry(around(traceId ? { trace_id: traceId } : {}, row.at, row.end, traceId ? 600000 : 120000), at)
  }

  const activity = useActivity(mode !== 'party', !!focusName || !!server || (tab === 'hardening' && check === 'bypass'))

  // ---- the cards in the Substrate column, with their lifecycle state
  const cards = useMemo(() => {
    if (!model) return []
    const list = model.agents.filter((a) => !simulated || a.story).map((a) => ({ ...a, state: agentLife(a, snap.pools) }))
    // An agent the filters left out is not brought back by a call it made.
    const known = new Set(snap.agents.map((a) => a.name))
    // Anything on screen that the roster does not list still gets a card.
    for (const e of model.history) {
      if (!isTraffic(e) || known.has(e.actor) || !e.actor || e.actor.startsWith('sandbox ')) continue
      if (model.pool || (model.ns && e.atespace !== model.ns) || !matchesSearch({ name: e.actor, namespace: e.atespace }, model.needle)) continue
      known.add(e.actor)
      list.push({ name: e.actor, state: 'Idle' })
    }
    return list
  }, [model, snap, simulated])
  const byCard = new Map(cards.map((a) => [a.name, a]))
  // A callee the filters hide still has its real state.
  const stateOf = (name) => {
    const hidden = !byCard.has(name) && snap?.agents.find((a) => a.name === name)
    return byCard.get(name)?.state || (hidden ? agentLife(hidden, snap.pools) : 'Idle')
  }

  // A card is known, or the data has not arrived yet: keep a linked focus either way.
  const focus = focusName && model && byCard.has(focusName)
    ? focusOn(focusName, { history: model.history, card: byCard.get(focusName), stateOf, steps: partySteps, index: party.index, party: simulated })
    : null
  // The slot breakdowns count the background nodes' agents too, as their KPIs do.
  const everyone = model && simulated ? [...cards, ...model.agents.filter((a) => !a.story)] : cards
  const noise = { hide: hideNoise, set: setHideNoise, party: simulated }
  const quietened = model && hideNoise ? model.history.filter((e) => !isNoise(e)) : model?.history
  const drill = model ? buildDrill(drillSel, { events: quietened, snap, agents: everyone, stateOf }) : null
  const drillChatter = drill?.events.length || drillSel?.id === 'mcp' ? buildDrill(drillSel, { events: model.history, snap, agents: everyone, stateOf })?.events.filter(isNoise).length || 0 : 0

  // ---- Part 7 hardening audit, badges and capture status
  const audit = model ? runAudit(model.history, snap) : null
  const warnings = audit ? shields(audit) : new Map()
  const called = model ? badges(model.history) : new Map()
  const marksFor = (name) => ({ ...called.get(name), shield: warnings.get(name) })
  const filtering = useRef({})
  filtering.current = { active: !!model?.filtered, shown: byCard, clear: clearFilters }
  const focusAgent = useCallback((name) => {
    if (name) setTab('activity')
    else setTabState(baseTab.current)
    // Going to an agent the filters hide (an A2A callee, say) lifts them.
    const { active, shown: visibleCards, clear: lift } = filtering.current
    if (active && !visibleCards.has(name)) lift()
    setFocusName(name)
    setBypassPick(null)
    setJourney('')
    setDrill(null)
    setSelected(null)
  }, [setTab])
  const focused = useRef(focusName)
  focused.current = focusName
  const pickAgent = useCallback((name) => focusAgent(focused.current === name ? '' : name), [focusAgent])
  const drillRef = useRef(drillSel)
  drillRef.current = drillSel
  const openDrill = useCallback((id, name, find, only) => {
    const old = drillRef.current
    const same = old?.id === id && old?.name === name && old?.find === find && old?.view === only
    setDrill(same ? null : { id, name, find, view: only })
    if (same) setTabState(baseTab.current)
    else setTab('drill')
    setCheck('')
    setServer('')
    setFocusName('')
    setBypassPick(null)
  }, [setTab])
  const open = useRef(false)
  open.current = !!(focusName || drillSel || mcpScope)
  // The check and the server are the outer layer: the first clear closes what is on top.
  const clear = useCallback(() => {
    if (!open.current) { setCheck(''); setServer(''); setTabState((t) => (t === 'mcp' ? baseTab.current : t)) }
    setFocusName(''); setDrill(null); setJourney(''); setBypassPick(null); setMcpScope(null); setTraceScope('')
  }, [])
  const pickCheck = useCallback((id) => { setCheck(id); setBypassPick(null); setDrill(null); setSelected(null) }, [])
  // A click in a dock tab narrows that tab and lights the agent on the canvas.
  // It never changes tab: that is what "Open in Activity" is for.
  const scopeAgent = useCallback((name) => {
    const { active, shown: visibleCards, clear: lift } = filtering.current
    if (name && active && !visibleCards.has(name)) lift()
    setFocusName(name)
    setBypassPick(null)
    setJourney('')
  }, [])
  // Grids want the width: they open along the bottom.
  const along = useCallback(() => setDock((d) => ({ ...d, pos: 'bottom', collapsed: false, back: d.back || (d.pos === 'right' ? 'right' : undefined) })), [setDock])
  const openServer = useCallback((name) => {
    setServer(name); setBypassPick(null); setFocusName(''); setDrill(null); setSelected(null); setJourney('')
    setTab('mcp')
    along()
  }, [setTab, along])
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && !document.querySelector('.popover') && clear()
    const hash = () => setFocusName(hashAgent())
    window.addEventListener('keydown', key)
    window.addEventListener('hashchange', hash)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('hashchange', hash) }
  }, [clear])
  // A click on empty canvas clears; the end of a drag is not a click.
  const down = useRef([0, 0])
  const emptyClick = (e) => {
    if (Math.hypot(e.clientX - down.current[0], e.clientY - down.current[1]) > 5) return
    if (!e.target.closest('button, a, input, select, label, summary, [role=button], .tile, .traycard, .floor-badge, .floor-controls, .dockpanel, .station, .legend, .substrate')) clear()
  }

  const captureMarks = () => {
    if (!model) return {}
    const c = captureStatus(model.history, snap, mode)
    const injected = posture.filter((r) => r.injected.size).length
    const marks = {
      allow: c.egress.unsynced.length ? { tone: 'warn', text: '⚠ not synced', title: `${c.egress.unsynced.join(', ')} not synced` }
        : !c.egress.sourceOk ? { tone: 'warn', text: '⚠ not capturing', title: c.egress.error }
          : c.egress.capturing && { tone: 'ok', text: '● capturing', title: `${c.egress.records} atenet-egress records in view` },
      guard: c.guard.emitting && { tone: 'ok', text: '● telemetry', title: 'Prompt guard, rate limit and budget results seen in this window' },
      inject: !gatewayKeyCount(snap).n && injected > 0 && { tone: 'ok', text: '✓ injected', title: `${injected} ${injected === 1 ? 'agent' : 'agents'} with a credential injected at a gateway` },
    }
    return Object.fromEntries(Object.entries(marks).filter(([, v]) => v))
  }
  const posture = model ? credentialPosture(model.history, snap) : []
  // A replayed journey is drawn step by step, not as the focused agent's whole past.
  const canvasFocus = journey && mode === 'replay' ? null : focus
  // An agent holding no slot sends nothing: what is drawn for it is its past.
  const historical = !!canvasFocus && !bypassPick && !HOLDS_SLOT.has(canvasFocus.state) && canvasFocus.hops.length > 0

  // ---- calls that skipped agentgateway: in the window, and the kept history when live
  const direct = model ? model.history.filter((e) => e.bypass) : []
  const report = !simulated ? activity.data?.bypass : null
  const bypassRows = mode === 'live' && report ? report.rows : rowsFrom(direct)
  const older = mode === 'live' && report ? report.rows.reduce((n, r) => n + r.count, 0) : 0
    const pickBypass = (row, key) => { scopeAgent(row.agent); setBypassPick({ key, event: asEvent(row) }) }
  const openBypass = () => { setTab('hardening'); along(); setFocusName(''); setMcpScope(null); pickCheck('bypass') }
  const focusPath = useMemo(() => {
    const list = bypassPick ? [bypassPick.event] : focus?.hops || []
    if (!list.length) return null
    const hops = list.map((e, i) => ({ key: e.id, n: i + 1, points: refsOf(e), agent: e.actor, bypass: e.bypass, after: afterOf(e), outcome: isBlocked(e) ? 'blocked' : 'ok' }))
    const all = new Set(hops.flatMap((h) => h.points))
    for (const c of focus?.callees || []) all.add(`a2a:${c.name}`)
    return { current: hops.at(-1), participants: all, hops, active: all, missing: ['', '', ''] }
  }, [focus?.name, focus?.hops.at(-1)?.id, focus?.hops.length, focus?.callees.length, bypassPick]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- LLM tokens: the server's exact sums when live, the calls on screen otherwise
  const liveTokens = useTokens(span, mode === 'live')
  const spaces = new Map((snap?.agents || []).map((a) => [a.name, a.namespace]))
  const tokenRows = mode === 'live' ? liveTokens?.rows || []
    : rowsFromEvents(model?.history || []).map((r) => ({ ...r, namespace: r.namespace || spaces.get(r.agent) || '' }))
  const onScreen = model?.filtered ? new Set(model.agents.map((a) => a.name)) : null
  const tokens = {
    summary: summarise(tokenRows, (r) => !onScreen || onScreen.has(r.agent)),
    ofAgent: (name) => summarise(tokenRows, (r) => r.agent === name),
    of: (names) => summarise(tokenRows, (r) => names.has(r.agent)),
    label: mode === 'live' ? `last ${span}` : windowLabel,
    note: mode !== 'live' ? '' : !liveTokens ? 'Reading token totals…' : liveTokens.configured === false ? 'Token totals need ClickHouse, which is not connected.' : liveTokens.error ? `Token totals unavailable: ${liveTokens.error}` : '',
  }

  // ---- the step on screen
  const noisy = hideNoise ? shown.filter((e) => !isNoise(e)) : shown
  const latest = mode === 'live' ? noisy.at(-1) : null
  const event = mode === 'live' ? latest : current?.events[0]
  let step = null
  if (snap && event) {
    step = beatOf(event, snap, simulated ? current.caption : undefined)
    // Replay makes a step of its own for the identity check in front of a call.
    const via = mode === 'replay' && current.points.length === 2 && ['idp', 'kc'].includes(current.points[1]) && current.points[1]
    if (via && step.dest !== via) step = { agent: step.agent, target: via === 'kc' ? 'sign-in-issuer' : 'workload-issuer', phrase: 'identity verified', verdict: 'Verified', outcome: 'ok', dest: via, stages: { auth: 'pass' } }
  } else if (current) step = { agent: current.agent, target: '', phrase: current.caption, verdict: current.outcome === 'error' ? 'Error' : 'Recorded', outcome: current.outcome, dest: '', stages: {} }
  // A suspended agent sends nothing, so no live path is drawn from it.
  const asleep = mode !== 'replay' && !!step && byCard.get(step.agent)?.state === 'Suspended'
  const drawn = asleep ? { ...step, stages: {}, dest: '' } : step

  // The floors draw the same checks as the Flow view: every one the step passed.
  const checks = drawn ? STAGES.filter((s) => drawn.stages[s]) : []
  const stepPath = path && checks.length && path.current.points.includes('auth')
    ? (() => {
      const points = [path.current.points[0], ...checks, ...path.current.points.slice(1).filter((x) => !STAGES.includes(x))]
      const now = { ...path.current, points, after: afterOf(event) }
      return { ...path, current: now, hops: path.hops.map((hop) => (hop.key === now.key ? { ...hop, points, after: now.after } : hop)), active: new Set([...path.active, ...points]), participants: new Set([...path.participants, ...points]) }
    })() : path && event?.bypass ? { ...path, current: { ...path.current, bypass: event.bypass }, hops: path.hops.map((hop) => (hop.key === path.current.key ? { ...hop, bypass: event.bypass } : hop)) } : path

  // The step's own call, and behind it the latest call of each other running agent.
  const trail = { now: asleep ? null : event, others: [] }
  if (model && !focus && !selectionOpen(drillSel, server, check, tab)) {
    const recent = mode === 'live' ? noisy : model.history.slice(-260)
    trail.others = recent.filter((e) => isTraffic(e) && !isNoise(e) && (mode !== 'party' || HOLDS_SLOT.has(byCard.get(e.actor)?.state)) && (mode !== 'replay' || e.traceId === current?.chapter))
  }

  // A presentation clicker drives Party and Replay.
  const clicker = useRef({})
  clicker.current = { player, on: mode !== 'live' && steps.length > 0 }
  useEffect(() => {
    const key = (e) => {
      const { player: p, on } = clicker.current
      if (!on || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.target.closest('input:not([type=range]), select, textarea, [role=slider], [role=separator], [role=combobox]')) return
      if (e.key === ' ' && e.target.closest('button, a, summary, [role=button]')) return
      const act = { ArrowLeft: p.prev, PageUp: p.prev, ArrowRight: p.next, PageDown: p.next, ' ': p.toggle }[e.key]
      if (!act) return
      e.preventDefault()
      act()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  // ---- actor to worker pressure
  const samples = useRef([])
  const held = model ? model.pools.reduce((n, p) => n + (p.slots.known ? p.slots.used : 0), 0) : 0
  const slotsTotal = model ? model.pools.reduce((n, p) => n + (p.slots.known ? p.slots.capacity : 0), 0) : 0
  useEffect(() => {
    if (mode !== 'live' || !slotsTotal) { samples.current = []; return }
    samples.current = [...samples.current.slice(-39), held / slotsTotal]
  }, [live.snap?.generatedAt, mode]) // eslint-disable-line react-hooks/exhaustive-deps
  const dial = simulated
    ? { used: snap.counts.slots - snap.counts.free, capacity: snap.counts.slots, samples: pressureHistory(partySteps, party.index),
      snapshotting: snap.pools[0].slotStates.includes('Snapshotting'), label: NODE }
    : { used: held, capacity: slotsTotal, samples: mode === 'live' ? samples.current : [slotsTotal ? held / slotsTotal : 0, slotsTotal ? held / slotsTotal : 0], label: 'All worker pools' }
  const story = model?.pools.find((p) => p.slotList)
  const slots = story ? { used: story.slots.used, capacity: story.slots.capacity } : { used: held, capacity: slotsTotal }

  const calls = model ? model.history.filter((e) => route(e).lane === 'gateway') : null
  const denied = calls ? calls.filter(isBlocked).length : null
  const allowed = calls ? calls.length - denied : null
  const blocked = model ? model.history.filter((e) => e.hop.startsWith('sandbox>egress') && isBlocked(e)).length : null
  const disconnected = !live.streaming || !!live.error
  const bad = mode !== 'live' ? [] : Object.entries(snap?.sources || {}).filter(([, v]) => !v.ok)
  const inStack = view === 'exploded'

  const kpi = (id, drillId = id, only) => ({ id, active: drillSel?.id === drillId && drillSel?.view === only, onClick: () => openDrill(drillId, undefined, undefined, only) })
  const onCanvas = (next) => {
    if (next?.type === 'node' && next.id === 'mcp' && next.name) openServer(next.name)
    else if (next?.type === 'node') openDrill(next.id, next.name)
    else if (next?.type === 'agent') pickAgent(next.id)
    else onSelect(next)
  }

  const finder = (pick = focusAgent) => model && (
    <div className="agent-tools">
      <Finder text={filters.agent} needle={model.needle} ns={model.ns} namespaces={model.options.namespaces}
        matches={model.filtered ? cards : []} setFilter={setFilter} onPick={pick} present={present} />
    </div>
  )

  const tabs = [
    ...BASE_TABS.map(([id, label]) => ({ id, label })),
    drill && { id: 'drill', label: drill.title, onClose: () => { setDrill(null); setTabState(baseTab.current) } },
    server && { id: 'mcp', label: `Used by: ${server}`, onClose: () => { setServer(''); setTabState(baseTab.current) } },
    selected && { id: 'inspect', label: 'Inspector', onClose: () => onSelect(null) },
  ].filter(Boolean)
  const shownTab = tabs.some((t) => t.id === tab) ? tab : baseTab.current
  const auditSel = audit && !drill && shownTab === 'hardening' ? auditSelection(check, audit, model.history) : null
  const spaceOf = new Map((snap?.agents || []).map((a) => [a.name, a.namespace]))
  const uses = !server || !model ? [] : simulated ? usesFromEvents(model.history, server, spaceOf) : activity.data?.servers[server] || []
  // A user of the server with no call in the window is still drawn, from the
  // 30 days of telemetry the grid is read from.
  const calling = server && model ? model.history.filter((e) => e.target === server) : []
  const older30 = uses.filter((u) => !calling.some((e) => e.actor === u.agent) && cards.some((a) => a.name === u.agent)).map((u) => ({
    id: `use:${server}:${u.agent}`, ts: u.last || new Date(now).toISOString(), actor: u.agent, target: server, flowType: 'mcp', hop: 'agent>gateway>services', stage: 'services', verdict: 'allow', detail: '', policy: '',
  }))
  const mcpSel = server && !drill && shownTab === 'mcp' && model ? {
    id: 'mcp-agents', title: server, server, nodes: ['mcp'], events: [...older30, ...calling], columns: [], rows: [], callees: null,
    agents: new Set(uses.map((u) => u.agent)), levels: new Map(uses.map((u) => [u.agent, 'mcp'])),
  } : null
  // A server or tool picked in a dock tab lights the agents that called it.
  const scoped = !drill && !mcpSel && !auditSel && !focus && mcpScope && model
    ? model.history.filter((e) => e.target === mcpScope.server && (!mcpScope.tool || e.tool === mcpScope.tool)) : null
  const scopeSel = scoped ? {
    id: 'scope', title: mcpScope.server, server: mcpScope.server, nodes: ['mcp'], events: scoped, columns: [], rows: [], callees: null, agents: new Set(scoped.map((e) => e.actor)),
  } : null
  const selection = drill || mcpSel || auditSel || scopeSel
  // The pale paths: live, everything still held, so a quiet hour still shows who
  // calls what. Dots are only for calls of the last five minutes.
  const carded = new Set(cards.map((a) => a.name))
  const known = !model ? [] : mode === 'live' && !model.filtered ? all.filter((e) => carded.has(e.actor)) : model.history
  // What has just happened: the step being played, or the live arrivals.
  const pulse = {
    beat: mode === 'live' ? '' : `${mode}:${player.index}`,
    events: (mode === 'live' ? noisy : model?.shown || []).map((e) => ({ id: e.id, actor: e.actor, target: e.target, denied: isBlocked(e) })),
  }

  // A dock with nothing in it folds away and the stage takes the room.
  // One or two records are already in the caption band. A replay counts all of its
  // records, so the layout never moves while it plays.
  const records = mode === 'replay' ? (rec?.events || []).filter((e) => !hideNoise || !isNoise(e)) : quietened
  const bare = !!model && ((shownTab === 'events' && records.length < 3) || (shownTab === 'activity' && !focus))
  const shut = dock.collapsed || (bare && !peek)
  const dockShown = shut === dock.collapsed ? dock : { ...dock, collapsed: shut }
  const setDockShown = (change) => {
    setPeek(!change(dockShown).collapsed)
    setDock((d) => change({ ...d, collapsed: d.collapsed || (bare && !peek) }))
  }
  if (peek && !bare && !dock.collapsed) setPeek(false)
  const typeScale = present ? (shut ? 1.25 : 1.15) : SCALE

  // The same for the floors: one path per agent, or up to three for a selection.
  const trails = []
  if (view === 'exploded' && !focus) {
    const from = selection ? selection.events : trail.others
    const each = new Map(drawn && !selection && trail.now ? [[drawn.agent, 9]] : [])
    for (const e of [...from].reverse()) {
      const n = each.get(e.actor) || 0
      if (!isTraffic(e) || n >= (selection ? 2 : 1) || (!n && each.size > 5)) continue
      const hop = { key: `t:${e.id}`, points: refsOf(e), agent: e.actor, bypass: e.bypass, after: afterOf(e), outcome: isBlocked(e) ? 'blocked' : 'ok' }
      if (trails.some((t) => t.agent === hop.agent && t.points.join() === hop.points.join())) continue
      each.set(e.actor, n + 1)
      trails.push(hop)
    }
  }

  const serverFor = (pod) => snap && routeFor(snap, pod)
  // What the dock tabs are narrowed to, and how each part is cleared.
  const scope = {
    agent: focusName, clearAgent: () => scopeAgent(''), openActivity: focusAgent,
    server: mcpScope?.server || '', tool: mcpScope?.tool || '', clearServer: () => setMcpScope(null),
  }
  const eventScope = {
    agent: focusName, clearAgent: scope.clearAgent, openActivity: focusAgent,
    trace: traceScope && selected?.id === traceScope ? traceScope : '', clearTrace: () => { setTraceScope(''); onSelect(null) }, openInspector: () => setTab('inspect'),
  }
  // An event narrows the list to its trace; the Inspector waits for its link.
  const pickEvent = (e) => { setTraceScope(e.traceId || ''); onSelect({ type: 'trace', id: e.traceId, event: e }, true) }
  const replayJourney = async (agent, traceId) => {
    if (inStack) flatten()
    setJourney(agent)
    try {
      await replayTelemetry(new URLSearchParams({ trace_id: traceId }))
    } catch (e) {
      setLoadError(e.message)
      setMode('replay')
    }
  }
  const showTab = (id) => {
    if (id === 'drill' || id === 'inspect') return setTabState(id)
    setTab(id)
    if (id === 'mcp' || id === 'hardening') { setDrill(null); along() }
    return undefined
  }

  const panel = () => {
    if (!model) return null
    if (shownTab === 'activity') {
      if (!focus) return <p className="muted pad">Select an agent in the Agents column to see its activity.</p>
      return (
        <Dossier focus={{ ...focus, now: mode === 'live' ? Date.now() : current?.ts }} snap={snap} noise={noise} shield={warnings.get(focus.name)}
          posture={posture.find((r) => r.name === focus.name)} tokens={tokens.ofAgent(focus.name)} onAgent={pickAgent} bypass={bypassRows.filter((r) => r.agent === focus.name)}
          history={simulated ? null : activity} onReplay={replayJourney} onClose={clear} onInspect={() => onSelect({ type: 'agent', id: focus.name })} />
      )
    }
    if (shownTab === 'drill') return drill && <DrillPanel key={`${drill.id}:${drillSel.name || ''}:${drillSel.find || ''}:${drillSel.view || ''}`} drill={drill} noise={noise} chatter={drillChatter} onClose={() => { setDrill(null); setTabState(baseTab.current) }} onAgent={scopeAgent} scope={{ agent: focusName, clearAgent: scope.clearAgent, openActivity: focusAgent }} />
    if (shownTab === 'hardening') {
      return <Hardening audit={audit} snap={snap} events={model.history} scope={scope} active={check} onPick={pickCheck} serverFor={serverFor} onServer={(name) => setMcpScope({ server: name })}
        bypass={{ rows: bypassRows, sources: report?.sources || [], loading: mode === 'live' && activity.loading && !report, error: mode === 'live' && !report ? activity.error : '', picked: bypassPick?.key, onPick: pickBypass,
          spaceOf: (r) => r.namespace || spaceOf.get(r.agent) || '', note: simulated ? 'Simulated scenario: these calls are invented.' : mode === 'live' ? `Past 30 days, as far as each source goes back. In the ${windowLabel}: ${num(direct.length)}.` : 'Calls in this replay.' }}
        onAgent={scopeAgent} />
    }
    if (shownTab === 'mcp') {
      return <McpAgents key={server} server={server} uses={uses} loading={!simulated && activity.loading} error={simulated ? '' : activity.error}
        note={simulated ? 'Simulated scenario' : 'Past 30 days, from telemetry'} stateOf={(name) => (snap.agents.some((a) => a.name === name) || byCard.has(name) ? stateOf(name) : 'Deleted')}
        onAgent={scopeAgent} scope={{ agent: focusName, clearAgent: scope.clearAgent, openActivity: focusAgent }} onRecords={() => openDrill('mcp', server)} />
    }
    if (shownTab === 'events') return <Stream events={model.history} off={off} noise={noise} traceId={inspected?.type === 'trace' ? inspected.id : null} onSelect={pickEvent} scope={eventScope} />
    if (shownTab === 'agents') return <AgentGrid agents={model.agents} pods={snap.pods} snap={snap} events={model.history} tokens={tokenRows} now={mode === 'live' ? Date.now() : now} scope={{ agent: focusName, clearAgent: scope.clearAgent, openActivity: focusAgent }} onAgent={scopeAgent} finder={finder(scopeAgent)} />
    if (shownTab === 'usage') return <Usage events={model.history} snap={snap} mode={mode} noise={noise} windowLabel={windowLabel} tokens={tokens} now={now} scope={scope} onAgent={scopeAgent} onServer={(name, tool) => setMcpScope({ server: name, tool })} />
    if (shownTab === 'inspect') {
      return <Inspector selected={inspected} trace={inspectedTrace} activeSpans={spanId ? [spanId] : current?.spanIds} view={model} snap={snap} onSelect={onSelect} demo={simulated}
        telemetry={!!live.snap?.telemetry?.configured} onReplay={(query, agent) => replayTelemetry(query, null, { type: 'agent', id: agent })} />
    }
    return simulated
      ? <p className="muted pad">Telemetry history is live cluster data and is closed during the simulated scenario.</p>
      : <Telemetry snap={live.snap} noise={noise} replay={{ rec: mode === 'replay' ? rec : null, now }} onReplay={replayTelemetry} onPick={onPick} />
  }

  const count = (n, one, many) => (n === 1 ? one : many)

  // The home page's header changes the mode, the view and the theme here.
  const heard = useRef({})
  heard.current = { view, mode, switchMode, explode, flatten }
  useEffect(() => {
    const hear = (e) => {
      if (e.origin !== window.location.origin || e.data?.afui !== 'set') return
      const { theme: t, mode: m, view: v } = e.data
      const now = heard.current
      if (t) setTheme(t === 'dark' ? 'dark' : 'light')
      if (m && m !== now.mode && ['live', 'party', 'replay'].includes(m)) now.switchMode(m)
      if (v && v !== now.view) (v === 'exploded' ? now.explode : now.flatten)()
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])
  const backdrop = useShellBackdrop(present && !shell ? 'light' : theme)

  return (
    <div className={`app view-${view} mode-${mode}${present ? ' present' : ''}${shut ? ' dock-shut' : ''}${mode === 'live' && disconnected ? ' stale' : ''}`}>
      <div className="backdrop" style={backdrop} aria-hidden="true" />
      <div className="kpis">
        <div className="stats">
          <Stat {...kpi('sandboxes', 'active')} icon="slots" label={count(held, 'Sandbox', 'Sandboxes')} value={model ? (slotsTotal ? `${num(held)} / ${num(slotsTotal)}` : num(model.stats.active)) : num(null)} tone="info" />
          <Stat {...kpi('allowed', 'requests', 'allowed')} icon="allow" label={count(allowed, 'Request allowed', 'Requests allowed')} value={num(allowed)} tone="ok" />
          <Stat {...kpi('denied', 'requests', 'denied')} icon="block" label={count(denied, 'Request denied', 'Requests denied')} value={num(denied)} tone="block" />
          <Stat {...kpi('blocked')} icon="ext" label="Egress blocked" value={num(blocked)} tone="amber" />
          <Stat id="bypass" icon="bypass" active={check === 'bypass' && shownTab === 'hardening'} onClick={openBypass} label="Gateway bypass" value={model ? num(direct.length) : num(null)} tone={direct.length || older ? 'bypass' : 'quiet'}
            note={mode === 'live' && older > direct.length ? `${num(older)} in 30 days` : ''} />
          {mode === 'live' && <span className="window">{windowLabel}</span>}
          {mode === 'live' && disconnected && <span className="mode degraded" role="status">{live.snap ? `Reconnecting, data from ${hhmm(live.snap.generatedAt)}` : 'Connecting'}</span>}
        </div>
        <div className="bar-end">
          <div className="controlbar">
            {!present && (
              <button className={anim && !reduced ? 'anim on' : 'anim'} aria-pressed={anim && !reduced} disabled={reduced} onClick={() => setAnim(!anim)}
                title={reduced ? 'Off: this computer asks for reduced motion' : 'Moving dots along the paths, and other small movements'}>
                <Icon d={ICONS.motion} />Animation
              </button>
            )}
          </div>
          {model && <Dial {...dial} />}
          {model && !present && (
            <FilterBar view={model} setFilter={setFilter} clearFilters={clearFilters} off={off} toggleFlow={toggleFlow}
              party={simulated} windows={Object.keys(WINDOWS)} span={span} setSpan={mode === 'live' ? setSpan : null} />
          )}
        </div>
      </div>

      <Caption beat={step} present={present} index={player.index} count={mode === 'live' ? 0 : steps.length} idle={mode === 'live' ? 'No live traffic' : 'Pick a trace to replay'}
        note={(
          <>
            {mode === 'live' && bad.length > 0 && <span className="gap" title={bad.map(([k, v]) => `${k}: ${v.error}`).join('\n')}>{bad.length} {bad.length === 1 ? 'source' : 'sources'} degraded</span>}
            {quiet && (
          <button className="cta" disabled={loading || !live.snap?.telemetry?.configured} onClick={replayLast}
            title={live.snap?.telemetry?.configured ? 'Replay the most recent trace from ClickHouse' : 'ClickHouse is not connected'}>
            <Icon d={ICONS.replay} />Replay last trace
          </button>
        )}
            {model?.needle && model.agents.length === 0 && <span className="gap">No agents match.</span>}
            {mode === 'replay' && path?.missing.filter(Boolean).map((g) => <span key={g} className="gap">{g}</span>)}
          </>
        )} />

      {mode !== 'live' && <div className={`storybar ${mode}`}>
        {mode === 'party' && <PartyBar player={party} steps={partySteps} scale={scale} setScale={setScale} />}
        {mode === 'replay' && (
          <ReplayBar agents={[...new Set((live.snap?.agents || []).map((a) => a.name))].sort()} rec={rec} spanId={spanId} onLoad={loadTrace}
            player={replay} steps={replaySteps} loading={loading} error={loadError}
            recordings={(
              <div className="picker">
                <button className={menu === 'recordings' ? 'on' : ''} aria-expanded={menu === 'recordings'} onClick={() => setMenu(menu === 'recordings' ? '' : 'recordings')}>Recordings ▾</button>
                {menu === 'recordings' && (
                  <div className="popover replay-menu" role="dialog" aria-label="Recordings and telemetry">
                    <Recordings onPlay={(id) => { setMenu(''); return playRecording(id) }} />
                    <button onClick={() => { setTab('telemetry'); setMenu('') }}>Telemetry history</button>
                  </div>
                )}
              </div>
            )} />
        )}
      </div>}

      <div className={`body dock-${dock.pos}`} onPointerDown={(e) => { down.current = [e.clientX, e.clientY] }} onClick={emptyClick}>
        {!model ? <p className="muted pad">Initialising…</p> : (
          <div className={`canvas-col${inStack ? ' glassy' : ''}`}>
            {journey && mode === 'replay' && (
              <p className="prior" role="status" data-journey={journey}>Replaying the most recent recorded trace of <b>{journey}</b>, which is {stateOf(journey).toUpperCase()} now. These are past calls.</p>
            )}
            {bypassPick && (
              <p className="prior" role="status">{simulated ? 'Simulated' : 'Recorded'} bypass, not a live call: <b>{bypassPick.event.actor}</b> to <b>{bypassPick.event.target}</b>, last at {clock(bypassPick.event.ts)} on {new Date(bypassPick.event.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}.</p>
            )}
            {historical && (
              <p className="prior" role="status">Prior trace, not a live call: <b>{canvasFocus.name}</b> is {canvasFocus.state.toUpperCase()}. Its last call shown here was at {clock(canvasFocus.hops.at(-1).ts)}.</p>
            )}
            {inStack ? (
              <>
                <div className="viewbar">{finder()}</div>
                <Stack view={model} snap={snap} shown={model.shown} history={model.history} off={off} quiet={quiet} elevation={elevation}
                  raise={raise} setRaise={setRaise} onCollapse={flatten} selected={selected} onSelect={onCanvas} simulated={simulated}
                  onMore={() => setTab('agents')} known={known} motion={motion} live={mode === 'live'} pulse={pulse} now={now} present={present} step={drawn} path={canvasFocus ? focusPath : asleep ? null : stepPath} windowLabel={windowLabel} focus={canvasFocus} drill={selection} marksFor={marksFor} historical={historical} trails={trails} onBypass={openBypass} />
              </>
            ) : (
              <main className={`flatview${historical ? ' historical' : ''}`}>
                <LiveFlow trail={trail} bypass={bypassPick?.event} onBypass={openBypass} view={model} snap={snap} quiet={quiet} selected={selected} onSelect={onCanvas} onAgent={pickAgent}
                  present={present} step={drawn} events={model.history} windowLabel={windowLabel} now={simulated ? now : Date.now()}
                  stepping={mode !== 'live'} known={known} live={mode === 'live'} motion={motion} pulse={pulse}
                  cards={cards} slots={slots} tools={finder()} focus={canvasFocus} drill={selection} marksFor={marksFor} capture={captureMarks()} onServer={openServer} keyNote={model.history && gatewayKeyCount(snap).n ? { text: gatewayKeyCount(snap).label, title: GATEWAY_KEY_NOTE } : null} tokens={tokens} scale={typeScale} roomy />
              </main>
            )}
          </div>
        )}
        <Dock dock={dockShown} setDock={setDockShown} tabs={tabs} tab={shownTab} onTab={(id) => { setPeek(true); showTab(id) }}>{panel()}</Dock>
      </div>
    </div>
  )
}

function Stat({ id, label, value, tone = '', active, onClick, icon, note }) {
  return (
    <button className={`stat ${tone}${active ? ' on' : ''}`} data-kpi={id} aria-pressed={active} onClick={onClick} title={`${label}${note ? `, ${note}` : ''}: open the breakdown`}>
      <i className="stat-icon"><Glyph name={icon} size={18} /></i>
      <span className="stat-text"><strong>{value}</strong><span>{label}</span>{note && <small>{note}</small>}</span>
    </button>
  )
}

function Recordings({ onPlay }) {
  const [list, setList] = useState({ recordings: [], recording: false, captured: 0 })
  const [pick, setPick] = useState('')
  const [msg, setMsg] = useState('')
  const load = useCallback(() => api('/api/replay/recordings').then(setList).catch(() => {}), [])
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t) }, [load])

  const run = (fn) => async () => {
    setMsg('')
    try { await fn() } catch (e) { setMsg(e.message) }
    load()
  }
  const id = pick || list.recordings[0]?.id || ''

  return (
    <div className="controls">
      <select value={id} onChange={(e) => setPick(e.target.value)} aria-label="Recording">
        {list.recordings.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.count})</option>)}
      </select>
      <button disabled={!id} onClick={run(() => onPlay(id))}>Play recording</button>
      <button className={list.recording ? 'rec on' : 'rec'}
        onClick={run(() => api(list.recording ? '/api/record/stop' : '/api/record/start', {}))}>
        {list.recording ? `Stop recording (${list.captured})` : 'Record live'}
      </button>
      {msg && <span className="warn small">{msg}</span>}
    </div>
  )
}
