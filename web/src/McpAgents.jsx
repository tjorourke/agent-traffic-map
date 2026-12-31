// Every agent that has used one MCP server, from the last seven days of
// telemetry, as a sortable and filterable grid.
import { useState } from 'react'
import DataGrid, { CellButton } from './DataGrid.jsx'
import ScopeBar from './ScopeBar.jsx'
import IdDot from './Identity.jsx'
import { lifeOf, num } from './lib.js'

const when = (ts) => (ts ? new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–')
const toolText = (u) => u.tools.map((t) => `${t.name} ×${t.n}`).join(', ') || (u.calls ? 'tool name not recorded' : 'none, listed tools only')
const columns = (onAgent) => [
  { id: 'agent', label: 'Agent', value: (r) => r.agent, cell: (r) => <><IdDot name={r.agent} /><CellButton onClick={() => onAgent(r.agent)}><b>{r.agent}</b></CellButton></> },
  { id: 'namespace', label: 'Namespace', wide: true, value: (r) => r.namespace || '', cell: (r) => r.namespace || '–' },
  { id: 'state', label: 'State', value: (r) => r.state, cell: (r) => <span className={`badge life-${lifeOf(r.state).toLowerCase()}`}>{r.state}</span> },
  { id: 'calls', label: 'Calls', num: true, value: (r) => r.calls, cell: (r) => num(r.calls) },
  { id: 'tools', label: 'Tools used', wide: true, value: toolText },
  { id: 'allowed', label: 'Allowed', num: true, wide: true, value: (r) => r.allowed, cell: (r) => num(r.allowed) },
  { id: 'denied', label: 'Denied', num: true, value: (r) => r.denied, cell: (r) => num(r.denied), tone: (r) => (r.denied ? 'v-block' : '') },
  { id: 'errors', label: 'Errors', num: true, wide: true, value: (r) => r.errors, cell: (r) => num(r.errors) },
  { id: 'last', label: 'Last call', num: true, wide: true, value: (r) => new Date(r.last).getTime(), cell: (r) => when(r.last) },
]

export default function McpAgents({ server, uses, loading, error, note, stateOf, onAgent, onRecords, scope }) {
  const [find, setFind] = useState('')
  const needle = find.trim().toLowerCase()
  const rows = uses.map((u) => ({ ...u, state: stateOf(u.agent) }))
    .filter((r) => (!scope.agent || r.agent === scope.agent) && (!needle || `${r.agent} ${r.namespace} ${r.state} ${toolText(r)}`.toLowerCase().includes(needle)))
  return (
    <div className="mcpagents" data-mcp-server={server}>
      <div className="grid-head">
        <h2>Agents that used {server}</h2>
        <span className="count">{num(uses.length)}</span>
        <span className="muted small">{note}</span>
        <button onClick={onRecords}>Call records</button>
      </div>
      <ScopeBar scope={scope} />
      {error && <p className="warn small">History unavailable: {error}</p>}
      {loading && !uses.length && <p className="muted small">Reading history…</p>}
      {!loading && !error && !uses.length && <p className="muted small">No recorded activity on this server.</p>}
      {uses.length > 0 && (
        <>
          <input type="search" className="grid-filter" value={find} placeholder="Filter agents, namespaces, states or tools" aria-label="Filter agents using this server" onChange={(e) => setFind(e.target.value)} />
          <DataGrid label={`Agents that used ${server}`} columns={columns(onAgent)} rows={rows} rowKey={(r) => r.agent} initialSort={['last', -1]}
            onRow={(r) => onAgent(r.agent)} rowProps={(r) => ({ 'data-mcp-agent': r.agent, className: scope.agent === r.agent ? 'on' : '' })} />
          {rows.length === 0 && <p className="muted small">Nothing matches the filter.</p>}
        </>
      )}
    </div>
  )
}
