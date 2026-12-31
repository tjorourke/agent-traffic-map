// The Agents tab: one row per agent with what it has done in the window, then
// the platform pods that are not agents.
import DataGrid, { CellButton } from './DataGrid.jsx'
import ScopeBar from './ScopeBar.jsx'
import IdDot from './Identity.jsx'
import Glyph from './Icons.jsx'
import { exposuresOf, isGatewayCall } from './audit.js'
import { ago, isBlocked, isNoise, lifeOf, num } from './lib.js'

const ROSTER_ROWS = 200
const ORDER = { Starting: 0, Resuming: 0, Snapshotting: 0, Running: 0, Solving: 0, Ready: 1, Initialising: 2, Pending: 3, Suspended: 3, Failed: 4 }

function activityOf(events) {
  const by = new Map()
  for (const e of events) {
    const a = by.get(e.actor) || { llm: 0, mcp: 0, denied: 0, bypass: 0, last: 0 }
    by.set(e.actor, a)
    a.last = Math.max(a.last, new Date(e.ts).getTime() || 0)
    if (e.bypass) a.bypass++
    if (!isGatewayCall(e) && !e.hop.startsWith('sandbox>egress')) continue
    if (isBlocked(e)) a.denied++
    if (!isGatewayCall(e) || isNoise(e)) continue
    if (e.flowType === 'llm') a.llm++
    else if (e.flowType === 'mcp') a.mcp++
  }
  return by
}

const State = ({ state }) => <span className={`badge life-${lifeOf(state).toLowerCase()}`}>{state}</span>
const Flag = ({ name, title }) => <span className={`flag flag-${name}`} role="img" aria-label={title} title={title}><Glyph name={name === 'key' ? 'inject' : 'bypass'} size={15} /></span>

export default function AgentGrid({ agents, pods, snap, events, tokens, now, scope, onAgent, finder }) {
  const done = activityOf(events)
  const keyed = new Set(exposuresOf(snap).filter((x) => x.gatewayOnly).map((x) => x.name))
  const spent = new Map()
  for (const r of tokens) spent.set(r.agent, (spent.get(r.agent) || 0) + r.total)
  const all = [...agents].sort((a, b) => (ORDER[a.state] ?? 5) - (ORDER[b.state] ?? 5))
  const rows = (scope.agent ? all.filter((a) => a.name === scope.agent) : all.slice(0, ROSTER_ROWS)).map((a) => {
    const d = done.get(a.name) || { llm: 0, mcp: 0, denied: 0, bypass: 0, last: 0 }
    return {
      ...d, name: a.name, namespace: a.namespace || '', node: a.pool ? a.pool.split('/')[1] : '', state: a.state, // Party's snapshot stamps every agent with the step's own time, so only its events count.
      last: Math.max(d.last, snap.party ? 0 : new Date(a.lastSeen || 0).getTime() || 0), tokens: spent.get(a.name) || 0, key: keyed.has(a.name),
    }
  })
  const columns = [
    { id: 'agent', label: 'Agent', value: (r) => r.name, cell: (r) => <><IdDot name={r.name} /><CellButton onClick={() => onAgent(r.name)}><b>{r.name}</b></CellButton></> },
    { id: 'namespace', label: 'Namespace', wide: true, value: (r) => r.namespace, cell: (r) => r.namespace || '–' },
    { id: 'node', label: 'Worker / node', wide: true, value: (r) => r.node, cell: (r) => r.node || '–' },
    { id: 'state', label: 'State', value: (r) => r.state, cell: (r) => <State state={r.state} /> },
    { id: 'last', label: 'Last active', value: (r) => r.last, cell: (r) => (r.last ? ago(r.last, now) : '–') },
    { id: 'llm', label: 'LLM calls', num: true, wide: true, value: (r) => r.llm, cell: (r) => num(r.llm) },
    { id: 'tokens', label: 'Tokens', num: true, wide: true, value: (r) => r.tokens, cell: (r) => num(r.tokens) },
    { id: 'mcp', label: 'MCP calls', num: true, wide: true, value: (r) => r.mcp, cell: (r) => num(r.mcp) },
    { id: 'denied', label: 'Denied', num: true, wide: true, value: (r) => r.denied, cell: (r) => num(r.denied), tone: (r) => (r.denied ? 'v-block' : '') },
    { id: 'flags', label: 'Flags', wide: true, value: (r) => (r.bypass ? 2 : 0) + (r.key ? 1 : 0),
      cell: (r) => <>{r.key && <Flag name="key" title="Gateway key in agent environment" />}{r.bypass > 0 && <Flag name="bypass" title="Bypassed agentgateway" />}</> },
  ]
  const workers = pods.filter((p) => p.role === 'worker')
  const rest = pods.filter((p) => p.role !== 'worker')
  const notReady = rest.filter((p) => p.state !== 'Ready')
  const platform = [...workers, ...notReady]
  return (
    <div className="agentgrid">
      <div className="grid-toolbar">
        <span className="grid-count">{scope.agent ? `${num(rows.length)} of ` : ''}{num(agents.length)} {agents.length === 1 ? 'agent' : 'agents'}{agents.length > ROSTER_ROWS && !scope.agent ? `, showing ${ROSTER_ROWS}` : ''}</span>
        {finder}
      </div>
      <ScopeBar scope={scope} />
      <DataGrid label="Agents" columns={columns} rows={rows} rowKey={(r) => `${r.namespace}/${r.name}`} onRow={(r) => onAgent(r.name)}
        rowProps={(r) => ({ 'data-agent-row': r.name, className: scope.agent === r.name ? 'on' : '' })} />
      {rows.length === 0 && <p className="muted small">No agents match.</p>}
      {rest.length > 0 && <p className="muted small">{rest.length - notReady.length} of {rest.length} platform and MCP pods ready.</p>}
      {platform.length > 0 && !scope.agent && (
        <DataGrid label="Platform pods" rows={platform} rowKey={(p) => `${p.namespace}/${p.name}`} columns={[
          { id: 'pod', label: 'Pod', value: (p) => p.name },
          { id: 'namespace', label: 'Namespace', wide: true, value: (p) => p.namespace },
          { id: 'role', label: 'Role', wide: true, value: (p) => (p.role === 'worker' ? 'worker pod' : p.role) },
          { id: 'state', label: 'State', value: (p) => p.state, cell: (p) => <State state={p.state} /> },
        ]} />
      )}
    </div>
  )
}
