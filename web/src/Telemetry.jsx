import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FLOWS, api, clock, isNoise, lifecycle, num } from './lib.js'
import NoisePill from './Noise.jsx'

const RANGES = [['15m', '15 min'], ['1h', '1 hour'], ['6h', '6 hours'], ['24h', '24 hours'], ['7d', '7 days'], ['custom', 'Custom']]
const BADGES = { substrate: 'Sandbox', a2a: 'A2A', mcp: 'MCP', llm: 'LLM', cred: 'Credential', egress: 'Egress', tool: 'Agent tool' }
const ROWS = 400

export const stamp = (ts) => `${new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${clock(ts)}`
const duration = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60000)} min`)
const iso = (ms) => new Date(ms).toISOString()

// The request for the telemetry around one moment or run, padded so that
// records at its edges are included.
export function around(filter, fromMs, toMs, pad) {
  return new URLSearchParams({ ...filter, from: iso(fromMs - pad), to: iso(toMs + pad) })
}

const verdictText = (r) => (r.blocked ? `✕ ${r.blocked} blocked` : r.errors ? `! ${r.errors} ${r.errors === 1 ? 'error' : 'errors'}` : '✓ no blocks or errors')

// One agent's past sessions from ClickHouse, each with a replay.
export function AgentRuns({ agent, onReplay }) {
  const [range, setRange] = useState('24h') // 7 days takes several seconds to read
  const chosen = useRef(false)
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let stop = false
    setData(null)
    setError('')
    const q = new URLSearchParams({ agent, range, limit: '25', active: '1' })
    api(`/api/telemetry/sessions?${q}`).then((d) => {
      if (stop) return
      if (!d.total && range === '24h' && !chosen.current) setRange('7d')
      else setData(d)
    }).catch((e) => !stop && setError(e.message))
    return () => { stop = true }
  }, [agent, range])
  const play = async (r) => {
    setBusy(r.id)
    setError('')
    try {
      await onReplay(around({ session_id: r.id }, new Date(r.start).getTime(), new Date(r.end).getTime(), 30000), agent)
    } catch (e) { setError(e.message) }
    setBusy('')
  }
  return (
    <div className="agentruns">
      <div className="filters">
        {RANGES.filter(([k]) => k === '24h' || k === '7d').map(([k, l]) => <button key={k} className={range === k ? 'on' : ''} onClick={() => { chosen.current = true; setRange(k) }}>{l}</button>)}
      </div>
      {error && <p className="warn small">{error}</p>}
      {!data && !error && <p className="muted small">Reading ClickHouse…</p>}
      {data && data.total === 0 && <p className="muted small">No sessions for this agent in this window.</p>}
      {data?.runs.map((r) => (
        <div className="agentrun" key={r.id} title={r.id}>
          <time>{stamp(r.start)}</time>
          <span>{duration(r.durationMs)} · {num(r.spans)} spans</span>
          <span className={r.blocked ? 'v-block' : r.errors ? 'v-error' : 'v-allow'}>{verdictText(r)}</span>
          <button disabled={!!busy} onClick={() => play(r)}>{busy === r.id ? 'Loading…' : '▶ Replay'}</button>
        </div>
      ))}
      {data && data.total > data.runs.length && <p className="muted small">Newest {data.runs.length} of {num(data.total)} sessions. Telemetry has the rest.</p>}
    </div>
  )
}

export default function Telemetry({ snap, replay, onReplay, onPick, noise }) {
  const [tab, setTab] = useState('runs')
  return (
    <section className="dock" aria-label="Telemetry">
      <nav aria-label="Telemetry sections">
        {[['runs', 'Runs and replay'], ['spans', 'Span inspector'], ['tables', 'ClickHouse tables']].map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>
      {snap?.telemetry && !snap.telemetry.configured && (
        <p className="warn small">ClickHouse is not connected: no credential is mounted. Run <code>./connect-clickhouse.sh</code> from the lab folder. Live traffic from Loki, Tempo and Kubernetes is unaffected.</p>
      )}
      {tab === 'runs' && snap?.telemetry?.configured && <Runs snap={snap} onReplay={onReplay} />}
      {tab === 'spans' && <Inspector replay={replay} onPick={onPick} noise={noise} />}
      {tab === 'tables' && <Tables telemetry={snap?.telemetry} />}
    </section>
  )
}

function Runs({ snap, onReplay }) {
  const [range, setRange] = useState('24h')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [agent, setAgent] = useState('')
  const [kind, setKind] = useState('sessions')
  const [active, setActive] = useState(true)
  const [limit, setLimit] = useState(50)
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const custom = range === 'custom'
  const query = useCallback(() => {
    const q = new URLSearchParams()
    if (!custom) q.set('range', range)
    else {
      if (from) q.set('from', new Date(from).toISOString())
      if (to) q.set('to', new Date(to).toISOString())
    }
    if (agent) q.set('agent', agent)
    return q
  }, [custom, range, from, to, agent])

  const load = useCallback(() => {
    const q = query()
    q.set('limit', limit)
    if (active) q.set('active', '1')
    setBusy('list')
    setError('')
    api(`/api/telemetry/${kind}?${q}`).then(setData).catch((e) => { setData(null); setError(e.message) }).finally(() => setBusy(''))
  }, [query, limit, active, kind])
  useEffect(() => { if (!custom) load() }, [load, custom])

  const play = async (key, params) => {
    setBusy(key)
    setError('')
    try { await onReplay(params) } catch (e) { setError(e.message) }
    setBusy('')
  }
  const playRun = (r) => play(r.id, around(
    { [r.kind === 'trace' ? 'trace_id' : 'session_id']: r.id }, new Date(r.start).getTime(), new Date(r.end).getTime(), 30000))
  const gaps = (data?.coverage || []).filter((c) => !c.ok || c.truncated)

  return (
    <>
      <div className="filters">
        {RANGES.map(([k, l]) => <button key={k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>)}
        {custom && (
          <>
            <label>From <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <button onClick={load}>List runs</button>
          </>
        )}
        <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
          <option value="">All agents</option>
          {[...new Set((snap?.agents || []).map((a) => a.name))].sort().map((n) => <option key={n}>{n}</option>)}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Group by">
          <option value="sessions">Sessions</option>
          <option value="traces">Traces</option>
        </select>
        <label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Hide sandbox-only</label>
        <button className="on" disabled={!!busy || (custom && !from)} onClick={() => play('window', query())}>
          {busy === 'window' ? 'Loading…' : 'Replay this window'}
        </button>
      </div>
      {error && <p className="warn small">{error}</p>}
      {gaps.length > 0 && (
        <p className="warn small">Incomplete: {gaps.map((c) => `${c.source} ${c.ok ? `hit its limit, oldest read ${c.earliest ? stamp(c.earliest) : 'unknown'}` : c.error}`).join('; ')}.</p>
      )}
      <div className="dock-scroll">
        {busy === 'list' && <p className="muted small">Loading runs…</p>}
        {data && data.total === 0 && <p className="muted small">No runs in this window.</p>}
        {data?.runs.map((r) => (
          <button key={r.id} className="run" disabled={!!busy} onClick={() => playRun(r)} title={r.id}>
            <time>{stamp(r.start)}</time>
            <b>{r.agents.join(', ') || 'unknown agent'}</b>
            <span className="badges">{r.badges.map((b) => <i key={b} className={`flow-${b === 'egress' ? 'egress_allow' : b === 'tool' ? 'mcp' : b}`}>{BADGES[b] || b}</i>)}</span>
            <span className="meta">{duration(r.durationMs)} · {r.spans} spans · {r.events} {r.events === 1 ? 'event' : 'events'}{r.tokens ? ` · ${num(r.tokens)} tok` : ''}</span>
            <span className={r.errors || r.blocked ? 'warn' : 'muted'}>{r.errors} {r.errors === 1 ? 'error' : 'errors'} · {r.blocked} blocked</span>
            <span className="muted">{busy === r.id ? 'Loading…' : '▶ Replay'}</span>
          </button>
        ))}
        {data && data.total > data.runs.length && limit < 200 && <button onClick={() => setLimit(limit + 50)}>Show more ({data.total} in total)</button>}
      </div>
    </>
  )
}

function useLiveSpans(on) {
  const [spans, setSpans] = useState([])
  useEffect(() => {
    if (!on) return undefined
    const load = () => api('/api/telemetry/spans').then((r) => setSpans(r.spans)).catch(() => {})
    load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [on])
  return spans
}

// Spans, plus the events that have no span (egress and credential logs).
export function inspectorRows(spans, events) {
  const linked = new Map()
  for (const e of events) linked.set(e.id, e)
  const used = new Set()
  const byId = new Map(spans.map((s) => [s.spanId, s]))
  const depth = (s) => {
    let n = 0
    for (let p = byId.get(s.parentId); p && n < 8; p = byId.get(p.parentId)) n++
    return n
  }
  const rows = spans.map((s, i) => {
    if (s.eventId) used.add(s.eventId)
    return { key: `s${i}:${s.spanId}:${s.startMs}`, at: s.startMs, end: s.startMs + s.durMs, span: s, event: linked.get(s.eventId), depth: depth(s) }
  })
  for (const e of events) {
    if (used.has(e.id)) continue
    const end = new Date(e.ts).getTime()
    rows.push({ key: e.id, at: end - e.latencyMs, end, event: e, depth: 0 })
  }
  return rows.sort((a, b) => a.at - b.at)
}

function attributes({ span, event }) {
  const out = []
  if (span) {
    out.push(['table', span.table], ['service', span.service], ['kind', span.kind], ['status', span.status], ['trace_id', span.traceId],
      ['span_id', span.spanId], ['parent_span_id', span.parentId], ['duration', duration(span.durMs)], ...Object.entries(span.attrs || {}))
  }
  if (event) {
    out.push(['flow', FLOWS[event.flowType]], ['from', event.actor], ['to', event.target], lifecycle(event) ? ['state', lifecycle(event)] : ['verdict', event.verdict], ['policy', event.policy],
      ['identity', event.identity], ['issuer', event.issuer], ['input tokens', event.inputTokens], ['output tokens', event.outputTokens],
      ['source', [event.source, ...(event.also || [])].join(', ')], ['correlation', event.inferred ? 'inferred from sandbox and time' : ''])
    if (!span) out.push(['detail', event.detail], ['trace_id', event.traceId], ['latency', event.latencyMs ? duration(event.latencyMs) : ''])
  }
  return out.filter(([, v]) => v !== undefined && v !== '' && v !== 0)
}

// A span of a discovery call, or the event that stands for one.
const chatterRow = (r) => (r.event ? isNoise(r.event) : /^(tools|prompts|resources)\/list$|^server\/discover$|^subscriptions\/listen$|^initialize$|^notifications\/initialized$|^ping$/.test(r.span?.attrs?.['mcp.method.name'] || '') && r.span.status !== 'Error' && !r.span.attrs.reason)

function Inspector({ replay, onPick, noise }) {
  const live = useLiveSpans(!replay.rec)
  const [picked, setPicked] = useState('')
  const [find, setFind] = useState('')
  const [status, setStatus] = useState('')
  const rec = replay.rec
  const every = useMemo(() => inspectorRows(rec ? rec.spans || [] : live, rec ? rec.events : []), [rec, live])
  const chatter = useMemo(() => every.filter(chatterRow).length, [every])
  const all = useMemo(() => (noise?.hide ? every.filter((r) => !chatterRow(r)) : every), [every, noise?.hide])
  const extents = useMemo(() => {
    const m = new Map()
    for (const r of all) {
      const id = r.span?.traceId || r.event?.traceId || r.key
      const x = m.get(id)
      if (x) { x[0] = Math.min(x[0], r.at); x[1] = Math.max(x[1], r.end) } else m.set(id, [r.at, r.end])
    }
    return m
  }, [all])
  const needle = find.toLowerCase()
  const match = needle ? all.filter((r) => JSON.stringify([r.span, r.event]).toLowerCase().includes(needle)) : all
  // Keep the rendered list around the replay position, or the newest rows live.
  const now = rec ? replay.now : Infinity
  let centre = match.findIndex((r) => r.at > now)
  if (centre < 0) centre = match.length
  const start = Math.max(0, Math.min(match.length - ROWS, centre - ROWS / 2))
  const rows = rec ? match.slice(start, start + ROWS) : match.slice(-ROWS).reverse()
  const sel = all.find((r) => r.key === picked)

  return (
    <>
      <div className="filters">
        <span className="small muted">{rec ? `Replay: ${match.length} records` : `Live from ClickHouse: ${match.length} newest spans`}{match.length > rows.length ? `, showing ${rows.length}` : ''}</span>
        <NoisePill noise={noise} count={chatter} />
        <input type="search" placeholder="Filter by agent, tool, trace, status…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Filter spans" />
        <span className="small muted" role="status">{status || 'Click a row to jump the view to that moment.'}</span>
      </div>
      <div className="inspect">
        <div className="dock-scroll mono">
          {rows.map((r) => {
            const id = r.span?.traceId || r.event?.traceId || r.key
            const [lo, hi] = extents.get(id)
            const total = Math.max(1, hi - lo)
            const bad = r.span?.status === 'Error' || r.event?.verdict === 'error' || r.event?.verdict === 'block'
            return (
              <button key={r.key} className={`row-span flow-${r.event?.flowType || 'substrate'}${r.key === picked ? ' on' : ''}${rec && r.at <= now ? '' : rec ? ' ahead' : ''}${bad ? ' bad' : ''}`}
                onClick={() => {
                  setPicked(r.key)
                  setStatus(rec ? '' : 'Loading this trace…')
                  onPick(r).then(() => setStatus('')).catch((e) => setStatus(e.message))
                }}>
                <time>{clock(r.at)}</time>
                <span className="who">{r.span?.agent || r.event?.actor || r.span?.service}</span>
                <span style={{ paddingLeft: r.depth * 10 }}>{r.span?.name || r.event?.detail || r.event?.flowType}</span>
                <span className="bar"><i style={{ left: `${(100 * (r.at - lo)) / total}%`, width: `${Math.max(1, (100 * (r.end - r.at)) / total)}%` }} /></span>
                <em>{duration(r.end - r.at)}</em>
                <span className="status">{bad ? '✕ ' : ''}{lifecycle(r.event) || r.event?.verdict || r.span?.status || ''}</span>
              </button>
            )
          })}
          {rows.length === 0 && <p className="muted">No spans{rec ? ' in this replay' : ' received yet'}.</p>}
        </div>
        <dl className="dock-scroll attrs mono">
          {sel ? attributes(sel).map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)
            : <p className="muted small">Select a row to see its attributes. Prompts, completions, request bodies, query strings and secret names are never read.</p>}
        </dl>
      </div>
    </>
  )
}

function Tables({ telemetry }) {
  if (!telemetry?.tables.length) return <p className="muted small">No table information yet.</p>
  return (
    <div className="dock-scroll">
      <table className="tables">
        <thead><tr><th>Table (database kagent)</th><th>Rows</th><th>Last hour</th><th>Newest record</th></tr></thead>
        <tbody>
          {telemetry.tables.map((t) => (
            <tr key={t.name}><td>{t.name}</td><td>{num(t.rows)}</td><td>{num(t.lastHour)}</td><td>{t.latest ? stamp(t.latest) : '–'}</td></tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">Recent counts are shown for the span, log and sandbox tables the app reads. Metrics tables are listed but not read; the rate counters come from Prometheus.</p>
    </div>
  )
}
