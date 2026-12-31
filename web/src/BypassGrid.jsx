// Every call to a model or an MCP server that skipped agentgateway: who made it,
// where it went, and whether atenet-egress let it out. Under the grid, what each
// source could and could not show.
import { useState } from 'react'
import DataGrid, { CellButton } from './DataGrid.jsx'
import IdDot from './Identity.jsx'
import { num } from './lib.js'

const when = (ts) => new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const EGRESS = { allowed: ['warn', 'Allowed'], blocked: ['bad', 'Blocked'], unseen: ['none', 'No egress record'] }

const keyOf = (r) => `${r.agent}|${r.host}|${r.kind}|${r.egress}`

export default function BypassGrid({ rows, sources, note, loading, error, picked, onPick, spaceOf }) {
  const [find, setFind] = useState('')
  const needle = find.trim().toLowerCase()
  const list = rows.filter((r) => !needle || `${r.agent} ${spaceOf(r)} ${r.host} ${r.kind} ${r.egress}`.toLowerCase().includes(needle))
  return (
    <div className="bypassgrid">
      {loading && !rows.length && <p className="muted small">Reading the egress history…</p>}
      {error && <p className="warn small"><span className="cpill warn">UNVERIFIED</span> The history could not be read: {error}</p>}
      {!loading && !error && !rows.length && (sources.some((s) => s.source === 'atenet-egress' && s.state !== 'ok')
        ? <p className="warn small">No bypass is recorded, but the egress log could not be checked.</p>
        : <p className="audit-clear">No call to a model or an MCP server skipped agentgateway.</p>)}
      {rows.length > 0 && (
        <>
          <input type="search" className="grid-filter" value={find} placeholder="Filter by agent, destination or result" aria-label="Filter bypass calls" onChange={(e) => setFind(e.target.value)} />
          <DataGrid label="Gateway bypass calls" rows={list} rowKey={keyOf} onRow={(r) => onPick(r, keyOf(r))}
            rowProps={(r) => ({ 'data-bypass-row': r.agent, 'data-egress': r.egress, className: picked === keyOf(r) ? 'on' : '' })}
            columns={[
              { id: 'agent', label: 'Agent', value: (r) => r.agent, cell: (r) => <><IdDot name={r.agent} /><CellButton onClick={() => onPick(r, keyOf(r))}><b>{r.agent}</b></CellButton> <span className="muted">{spaceOf(r)}</span></> },
              { id: 'host', label: 'Destination', value: (r) => r.host, cell: (r) => <><b>{r.host}</b>{r.detail && <span className="muted"> {r.detail}</span>}</> },
              { id: 'kind', label: 'LLM or MCP', wide: true, value: (r) => r.kind, cell: (r) => <span className={`kind k-${r.kind}`}>{r.kind.toUpperCase()}</span> },
              { id: 'egress', label: 'atenet-egress', value: (r) => r.egress, cell: (r) => <span className={`cpill ${EGRESS[r.egress][0]}`}>{EGRESS[r.egress][1]}</span> },
              { id: 'calls', label: 'Calls', num: true, value: (r) => r.count, cell: (r) => <>{num(r.count)}{r.errors > 0 && <span className="muted"> ({num(r.errors)} failed)</span>}</> },
              { id: 'last', label: 'Last seen', num: true, wide: true, value: (r) => new Date(r.last).getTime(), cell: (r) => when(r.last) },
            ]} />
          {!list.length && <p className="muted small">Nothing matches the filter.</p>}
        </>
      )}
      <ul className="bypass-sources">
        {note && <li>{note}</li>}
        {sources.map((s) => (
          <li key={s.source} data-source-state={s.state}>
            <span className={`cpill ${s.state === 'ok' ? 'ok' : 'warn'}`}>{s.state === 'ok' ? 'Checked' : 'UNVERIFIED'}</span> <b>{s.source}</b>{s.checked > 0 && ` (${num(s.checked)} records)`}: {s.note}
          </li>
        ))}
      </ul>
    </div>
  )
}

// The same rows, from the events on screen.
export function rowsFrom(events) {
  const by = new Map()
  for (const e of events) {
    if (!e.bypass) continue
    const egress = e.verdict === 'block' ? 'blocked' : 'allowed'
    const key = `${e.actor}|${e.target}|${e.bypass}|${egress}`
    const r = by.get(key) || by.set(key, { agent: e.actor, namespace: e.atespace, host: e.target, kind: e.bypass, egress, count: 0, errors: 0 }).get(key)
    r.count++
    if (e.verdict === 'error') r.errors++
    Object.assign(r, { last: e.ts, detail: String(e.detail || '').replace(/^simulated: /, ''), traceId: e.traceId })
  }
  return [...by.values()].reverse()
}

// A row as one event, so the canvas can draw it as it draws any other call.
export const asEvent = (r) => ({
  id: `bypass:${r.agent}:${r.host}:${r.egress}`, ts: r.last, actor: r.agent, target: r.host, hop: `sandbox>egress>${r.egress === 'blocked' ? 'blocked' : 'external'}`,
  flowType: r.egress === 'blocked' ? 'egress_block' : 'egress_allow', stage: 'egress', verdict: r.egress === 'blocked' ? 'block' : 'allow', bypass: r.kind, count: r.count, detail: r.detail, policy: 'atenet-egress',
})
