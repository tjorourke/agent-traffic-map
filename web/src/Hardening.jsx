// The Part 7 hardening checks as a dock tab: one sub-tab per check, each a
// filterable grid of who is affected and why.
import { useState } from 'react'
import { CHECKS, GATEWAY_KEY_NOTE, flagged, gatewayKeyCount, serverName, sorted, upstreamCount } from './audit.js'
import BypassGrid from './BypassGrid.jsx'
import DataGrid, { CellButton } from './DataGrid.jsx'
import ScopeBar from './ScopeBar.jsx'
import IdDot from './Identity.jsx'
import { num } from './lib.js'

const WORD = { fail: 'Fails', warn: 'Warning', held: 'Held', seen: 'Seen' }

// The findings of one agent, or of the agents that called one MCP server, and
// the MCP servers those agents (or that filter) reach.
function narrowed(audit, snap, events, scope, serverOf) {
  if (!scope.agent && !scope.server) return { audit, snap, names: null }
  const calls = events.filter((e) => e.flowType === 'mcp' && !e.hop.startsWith('sandbox>')
    && (!scope.agent || e.actor === scope.agent) && (!scope.server || e.target === scope.server) && (!scope.tool || e.tool === scope.tool))
  const names = new Set(scope.server ? calls.map((e) => e.actor) : [scope.agent])
  const servers = new Set(scope.server ? [scope.server] : calls.map((e) => e.target))
  const reached = (pod) => servers.has(serverOf(pod)) || servers.has(pod)
  const out = Object.fromEntries(CHECKS.map((c) => [c.id, new Map([...audit[c.id]].filter(([name]) => (c.id === 'upstream' ? reached(name) : names.has(name))))]))
  const exposures = (snap.posture?.exposures || []).filter((x) => (x.role === 'mcp' ? reached(serverName(x.name)) : names.has(x.name)))
  return { audit: out, names, snap: { ...snap, agents: snap.agents.filter((a) => names.has(a.name)), posture: { ...snap.posture, exposures } } }
}

export default function Hardening({ audit: whole, snap: everything, events, active, onPick, onAgent, serverFor, onServer, bypass, scope }) {
  const [find, setFind] = useState('')
  const { audit, snap, names } = narrowed(whole, everything, events, scope, (pod) => serverFor(pod))
  const bypassRows = names ? bypass.rows.filter((r) => names.has(r.agent)) : bypass.rows
  // The tab opens on the same check whatever it is narrowed to.
  const check = active || (CHECKS.find((c) => c.id !== 'bypass' && [...whole[c.id].values()].some((f) => flagged(f.level))) || CHECKS[1]).id
  const def = CHECKS.find((c) => c.id === check)
  const servers = check === 'upstream'
  const needle = find.trim().toLowerCase()
  const space = new Map(everything.agents.map((a) => [a.name, a.namespace]))
  const all = sorted(audit[check])
  const rows = all.filter((f) => !needle || `${f.name} ${space.get(f.name) || ''} ${[...f.reasons.keys()].join(' ')}`.toLowerCase().includes(needle))
  const key = gatewayKeyCount(snap)
  const open = (name) => (servers ? onServer(serverFor(name) || name) : onAgent(name))
  return (
    <div className="hardening" data-check-open={check}>
      <ScopeBar scope={scope} />
      <div className="hsummary">
        <p className="keynote" title={GATEWAY_KEY_NOTE}>{key.label}</p>
        <p className="keynote">Upstream secret in MCP server: {num(upstreamCount(snap))}</p>
      </div>
      <div className="subtabs" role="tablist" aria-label="Hardening checks">
        {CHECKS.map((c) => {
          const n = c.id === 'bypass' ? new Set(bypassRows.map((r) => r.agent)).size : [...audit[c.id].values()].filter((f) => flagged(f.level)).length
          return (
            <button key={c.id} role="tab" data-check={c.id} aria-selected={check === c.id} className={check === c.id ? 'on' : ''} title={c.about}
              onClick={() => { setFind(''); onPick(c.id) }}>{c.short} <i>{num(n)}</i></button>
          )
        })}
      </div>
      <p className="muted small">{def.about}</p>
      {check === 'bypass' ? <BypassGrid {...bypass} rows={bypassRows} /> : all.length === 0 ? <p className="audit-clear">Nothing found. {servers ? 'No MCP server pod' : 'No agent'} {scope.agent || scope.server ? 'in this filter' : 'in this window'} has this finding.</p> : (
        <>
          <input type="search" className="grid-filter" value={find} placeholder={`Filter by ${servers ? 'server' : 'agent'} or reason`} aria-label="Filter findings" onChange={(e) => setFind(e.target.value)} />
          <DataGrid key={check} label={def.label} rows={rows} rowKey={(f) => f.name} onRow={(f) => open(f.name)}
            rowProps={(f) => ({ 'data-finding': f.name, 'data-level': f.level, className: (servers ? scope.server && (serverFor(f.name) || f.name) === scope.server : scope.agent === f.name) ? 'on' : '' })}
            columns={[
              { id: 'name', label: servers ? 'MCP server' : 'Agent', value: (f) => f.name, cell: (f) => <>{!servers && <IdDot name={f.name} />}<CellButton onClick={() => open(f.name)}><b>{f.name}</b></CellButton></> },
              !servers && { id: 'namespace', label: 'Namespace', wide: true, value: (f) => space.get(f.name) || '', cell: (f) => space.get(f.name) || '–' },
              { id: 'level', label: 'Result', value: (f) => WORD[f.level], cell: (f) => <span className={`cpill ${f.level === 'fail' ? 'bad' : f.level === 'warn' ? 'warn' : 'none'}`}>{WORD[f.level]}</span> },
              { id: 'reason', label: 'Reason', value: (f) => [...f.reasons.keys()].join(' '), cell: (f) => [...f.reasons].sort((a, b) => flagged(b[1].level) - flagged(a[1].level)).map(([reason, r]) => <div key={reason}>{reason}{r.n > 1 ? ` (×${num(r.n)})` : ''}</div>) },
            ].filter(Boolean)} />
          {rows.length === 0 && <p className="muted small">Nothing matches the filter.</p>}
        </>
      )}
    </div>
  )
}
