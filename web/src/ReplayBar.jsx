// Replay controls, the same in both views: a time range, an ID box, the traces
// that match, and playback over the hops of the one that is loaded.
import { useCallback, useEffect, useState } from 'react'
import { stamp } from './Telemetry.jsx'
import Scrub from './Scrub.jsx'
import { ms } from './steps.js'
import { api, openWholeTrace } from './lib.js'

export const RANGES = [['15m', 'Last 15m'], ['1h', 'Last 1h'], ['6h', 'Last 6h'], ['24h', 'Last 24h'], ['7d', 'Last 7d'], ['custom', 'Custom']]
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
export const short = (id) => (id ? id.slice(0, 8) : '')
const OUTCOMES = { ok: '✓ ok', blocked: '✕ blocked', error: '! error' }

export default function ReplayBar({ agents, rec, spanId, onLoad, player, steps, loading, error, recordings }) {
  const [range, setRange] = useState('1h')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [agent, setAgent] = useState('')
  const [outcome, setOutcome] = useState('')
  const [find, setFind] = useState('')
  const [list, setList] = useState(null)
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [finding, setFinding] = useState(false)

  const window_ = useCallback(() => {
    const q = new URLSearchParams()
    if (range !== 'custom') q.set('range', range)
    else {
      if (from) q.set('from', new Date(from).toISOString())
      if (to) q.set('to', new Date(to).toISOString())
    }
    return q
  }, [range, from, to])

  // The list follows the range and filters.
  useEffect(() => {
    if (range === 'custom' && !from) return undefined
    let stop = false
    const q = window_()
    q.set('limit', '40')
    q.set('active', '1')
    if (agent) q.set('agent', agent)
    if (outcome) q.set('outcome', outcome)
    setBusy(true)
    setProblem('')
    api(`/api/telemetry/traces?${q}`)
      .then((d) => !stop && setList(d))
      .catch((e) => { if (!stop) { setList(null); setProblem(e.message) } })
      .finally(() => !stop && setBusy(false))
    return () => { stop = true }
  }, [window_, range, from, agent, outcome])

  const needle = find.trim().toLowerCase()
  // A whole ID is looked up with Find, so it does not narrow the list to nothing.
  const wholeId = /^([0-9a-f]{16}|[0-9a-f]{32})$/.test(needle)
  const traces = (list?.traces || []).filter((t) => !needle || wholeId || `${t.traceId} ${t.agent} ${t.hopSummary}`.toLowerCase().includes(needle))
  const submit = (e) => {
    e.preventDefault()
    const id = needle.replace(/-/g, '')
    if (/^[0-9a-f]{16}$/.test(id)) onLoad({ spanId: id })
    else if (/^[0-9a-f]{32}$/.test(id)) onLoad({ traceId: id })
    else { setOpen(true); return }
    setOpen(false)
    setFinding(false)
  }
  const pick = (t) => {
    setOpen(false)
    setFinding(false)
    onLoad({ traceId: t.traceId, from: t.startTime, durationMs: t.durationMs })
  }
  const spans = rec?.spans || []
  const n = steps.length

  useEffect(() => {
    if (!finding) return undefined
    const close = (e) => e.key === 'Escape' && setFinding(false)
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [finding])

  return (
    <div className="playback replaybar" role="group" aria-label="Replay controls">
      <div className="picker">
        <button className={finding ? 'on' : ''} aria-expanded={finding} onClick={() => setFinding(!finding)}>Find trace ▾</button>
        {finding && (
          <div className="popover find-trace" role="dialog" aria-label="Find a trace">
            <div className="bar-row">
              <select value={range} onChange={(e) => { setRange(e.target.value); setOpen(true) }} aria-label="Time range">
                {RANGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              {range === 'custom' && (
                <>
                  <label>From <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
                  <label>To <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
                </>
              )}
              <span className="zone-name" title="Times are shown and entered in this time zone">{zone}</span>
            </div>
            <div className="bar-row">
              <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
                <option value="">All agents</option>
                {agents.map((a) => <option key={a}>{a}</option>)}
              </select>
              <select value={outcome} onChange={(e) => setOutcome(e.target.value)} aria-label="Outcome">
                <option value="">Any outcome</option>
                {Object.entries(OUTCOMES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <form onSubmit={submit} className="id-form">
                <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Trace ID or span ID" aria-label="Trace ID or span ID" />
                <button type="submit">Find</button>
              </form>
            </div>
            <div className="bar-row">
              <button className={open ? 'on' : ''} aria-expanded={open} onClick={() => setOpen(!open)}>
                {busy ? 'Loading traces…' : `Traces (${traces.length}${list && list.total > 40 && !needle ? ` of ${list.total}` : ''})`} ▾
              </button>
              {recordings}
            </div>
            {open && (
              <div className="trace-list" aria-label="Matching traces and spans">
                {spans.length > 0 && rec.traceId && (
                  <>
                    <h3>Spans in trace {short(rec.traceId)}</h3>
                    {spans.map((s, i) => (
                      <button key={s.spanId + i} className={`span-row${s.spanId === spanId ? ' on' : ''}`} onClick={() => { setOpen(false); setFinding(false); onLoad({ spanId: s.spanId }) }}>
                        <b>{s.service}</b><span>{s.name}</span><em>{ms(s.durMs)}</em><code>{short(s.spanId)}</code>
                      </button>
                    ))}
                  </>
                )}
                <h3>Traces</h3>
                {traces.map((t) => (
                  <button key={t.traceId} className={`trace-row ${t.outcome}${rec?.traceId === t.traceId ? ' on' : ''}`} onClick={() => pick(t)} title={`${t.traceId}\n${t.hopSummary}`}>
                    <time>{stamp(t.startTime)}</time><b>{t.agent || 'unknown agent'}</b><span className="verdict">{OUTCOMES[t.outcome]}</span>
                    <em>{ms(t.durationMs)} · {t.spanCount} {t.spanCount === 1 ? 'span' : 'spans'}</em><code>{short(t.traceId)}</code>
                  </button>
                ))}
                {!busy && traces.length === 0 && <p className="muted small">{problem || 'No traces match this range.'}</p>}
              </div>
            )}
          </div>
        )}
      </div>
      <button className="play" disabled={!n} onClick={player.toggle} aria-label={player.playing ? 'Pause' : 'Play'}>{player.playing ? '❚❚ Pause' : '▶ Play'}</button>
      <button disabled={!n} onClick={player.prev} aria-label="Previous hop">⏮</button>
      <button disabled={!n} onClick={player.next} aria-label="Next hop">⏭</button>
      <Scrub steps={steps} index={player.index} seek={player.seek} label="Timeline" />
      <select value={player.speed} onChange={(e) => player.setSpeed(Number(e.target.value))} aria-label="Speed">
        {[0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}
      </select>
      <span className="small muted loaded" role="status">
        {loading ? 'Loading trace…' : rec ? `${rec.traceId ? `trace ${short(rec.traceId)}` : rec.name}${spanId ? ` · span ${short(spanId)}` : ''}${rec.truncated ? ' · truncated' : ''}` : ''}
      </span>
      {rec?.traceId && !loading && <button className="whole-trace" data-wholetrace onClick={() => openWholeTrace(rec.traceId, spanId)} title="Who started this trace, and every record under it">Open whole trace</button>}
      {(error || problem) && <span className="warn small">{error || problem}</span>}
    </div>
  )
}
