// The docked drill-down for a KPI or a component box. Records with a verdict
// open on the refusals: Denied, Allowed or All, narrowed by text, ten to a page,
// each one line until it is opened.
import { useMemo, useState } from 'react'
import NoisePill from './Noise.jsx'
import ScopeBar from './ScopeBar.jsx'
import IdDot from './Identity.jsx'
import { LIFE, num } from './lib.js'

const AGENT_COLUMNS = new Set(['Agent', 'Caller', 'Callee'])
const PAGE = 10
const TARGETS = ['Destination', 'Target host or IP', 'MCP server', 'Model', 'Callee', 'Host', 'Credential', 'Identity', 'Worker pool']
const NOTES = ['Outcome', 'Verdict', 'Reason', 'Tool', 'Task', 'Scope', 'State', 'Callee now', 'Used for']

function Value({ column, value, onAgent }) {
  if (AGENT_COLUMNS.has(column) && value !== '–') return <button className="link" onClick={() => onAgent(value)}>{value}</button>
  if (LIFE[value]) return <span className={`state-tag life-${value.toLowerCase()}`}>{LIFE[value]} {value.toUpperCase()}</span>
  return <span className="value">{value}</span>
}

function Record({ row, columns, open, onToggle, onAgent }) {
  const cell = (name) => row.cells[columns.indexOf(name)]
  const agent = columns.findIndex((c) => AGENT_COLUMNS.has(c))
  const target = TARGETS.find((c) => columns.indexOf(c) > -1 && columns.indexOf(c) !== agent)
  const note = NOTES.filter((c) => columns.includes(c)).map(cell).filter((v) => v && v !== '–').join(' · ')
  const time = ['Time', 'Injected', 'Issued', 'Verified'].find((c) => columns.includes(c))
  return (
    <article className={`record ${row.tone || ''}${open ? ' open' : ''}`} data-agent-record={row.agent || undefined}>
      <button className="summary" aria-expanded={open} onClick={onToggle}>
        <i aria-hidden="true">{open ? '▾' : '▸'}</i>
        {time && <time>{cell(time)}</time>}
        <b>{agent > -1 && row.cells[agent] !== '–' && <IdDot name={row.cells[agent]} />}{agent > -1 ? row.cells[agent] : row.cells[0]}</b>
        {target && <span>{agent > -1 ? '→ ' : ''}{cell(target)}</span>}
        {note && <em>{note}</em>}
      </button>
      {open && (
        <div className="fields">
          {row.cells.map((value, i) => (
            <div key={columns[i]} data-field={columns[i]}>
              <span className="field">{columns[i]}</span>
              <Value column={columns[i]} value={value} onAgent={onAgent} />
            </div>
          ))}
          {row.extra?.map(([k, v]) => (
            <div key={k} data-field={k}><span className="field">{k}</span><span className="value">{v}</span></div>
          ))}
        </div>
      )}
    </article>
  )
}

export default function DrillPanel({ drill, onClose, onAgent, noise, chatter = 0, scope }) {
  const verdicts = drill.events.length > 0
  const denied = drill.rows.filter((r) => r.tone === 'block').length
  const [picked, setView] = useState(drill.view || '')
  const view = !verdicts ? 'all' : picked || (denied ? 'denied' : 'all')
  const [find, setFind] = useState(drill.find || '')
  const [open, setOpen] = useState(() => new Set())
  const [page, setPage] = useState(0)
  const needle = find.trim().toLowerCase()
  const rows = useMemo(() => drill.rows.filter((r) => (view === 'all' || (view === 'denied') === (r.tone === 'block'))
    && (!scope.agent || r.agent === scope.agent || r.cells.includes(scope.agent))
    && (!needle || [...r.cells, ...(r.extra || []).map((x) => x[1])].join(' ').toLowerCase().includes(needle))), [drill.rows, view, needle, scope.agent])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const at = Math.min(page, pages - 1)
  const shown = rows.slice(at * PAGE, at * PAGE + PAGE)
  const toggle = (key) => setOpen((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n })
  const pick = (v) => { setView(v); setPage(0) }
  return (
    <aside className="drill" aria-label={`${drill.title} drill-down`} data-drill={drill.id}>
      <header className="panel-head">
        <h2>{drill.title}</h2>
        <span className="count">{num(drill.total ?? drill.rows.length)}</span>
        <button className="ghost" onClick={onClose} aria-label="Close drill-down">✕</button>
      </header>
      <ScopeBar scope={scope} />
      <p className="panel-intro">{drill.intro} {num(drill.agents.size)} {drill.agents.size === 1 ? 'agent' : 'agents'} highlighted.</p>
      {drill.chips?.length > 0 && <div className="chips">{drill.chips.map(([k, n]) => <span key={k}>{k} <b>{num(n)}</b></span>)}</div>}
      <div className="drill-tools">
        {verdicts && (
          <div className="seg verdicts" role="group" aria-label="Verdict">
            {[['denied', 'Denied', denied], ['allowed', 'Allowed', drill.rows.length - denied], ['all', 'All', drill.rows.length]].map(([k, l, n]) => (
              <button key={k} className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => pick(k)}>{l} ({num(n)})</button>
            ))}
          </div>
        )}
        <input type="search" placeholder="Filter agent, destination, tool, reason…" aria-label="Filter records" value={find} onChange={(e) => { setFind(e.target.value); setPage(0) }} />
        <div className="drill-acts">
          <button onClick={() => setOpen(new Set(rows.map((r) => r.key)))}>Expand all</button>
          <button onClick={() => setOpen(new Set())}>Collapse all</button>
          {chatter > 0 && <NoisePill noise={noise} count={chatter} />}
        </div>
      </div>
      <div className="drill-rows">
        {rows.length === 0 && <p className="muted pad">{drill.rows.length ? 'No record matches.' : 'Nothing recorded yet.'}</p>}
        {shown.map((r) => <Record key={r.key} row={r} columns={drill.columns} open={open.has(r.key)} onToggle={() => toggle(r.key)} onAgent={onAgent} />)}
      </div>
      <footer className="pager">
        <button disabled={at === 0} onClick={() => setPage(at - 1)}>‹ Prev</button>
        <span role="status">Page {at + 1} of {pages} · {num(rows.length)} {rows.length === 1 ? 'record' : 'records'}</span>
        <button disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next ›</button>
      </footer>
    </aside>
  )
}
