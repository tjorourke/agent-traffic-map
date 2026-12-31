// What was clicked: a worker pool, an agent, a flow station or one trace.
import { useState } from 'react'
import { Stream } from './Panels.jsx'
import { AgentRuns } from './Telemetry.jsx'
import { pct, pctText, stations } from './model.js'
import { ago, clock, lifecycle, num, openWholeTrace } from './lib.js'

const NODE_NAMES = {
  idp: 'workload-issuer', kc: 'sign-in-issuer', provider: 'k8s-credential-provider', auth: 'agentgateway: Auth / JWT',
  inject: 'agentgateway: credential injection', guard: 'agentgateway: prompt guard and limits',
  mcp: 'MCP tools', a2a: 'A2A agents', llm: 'LLM backends', allow: 'atenet-egress allowed', block: 'atenet-egress blocked', ext: 'External APIs',
}
const NODE_POLICIES = {
  auth: ['JWT', 'API key', 'Authorisation', 'Tool authorisation'], inject: ['Credential injection'], guard: ['Prompt guard', 'Rate limit', 'Budget'],
}

export function Trace({ trace, active = [] }) {
  const spans = [...trace.spans].sort((a, b) => a.startMs - b.startMs)
  const from = spans.length ? spans[0].startMs : 0
  const total = Math.max(1, ...spans.map((s) => s.startMs - from + s.durMs))
  return (
    <div className="trace mono">
      <p className="muted small">{trace.events.length} events · {spans.length} spans</p>
      {trace.note && <p className="muted small">{trace.note}</p>}
      {spans.length === 0 && trace.events.map((e) => (
        <p key={e.id}>{clock(e.ts)} · {e.stage} · {e.actor} → {e.target} · {lifecycle(e) || e.verdict} · {e.detail}</p>
      ))}
      {spans.map((s, i) => (
        <div className={`span${active.includes(s.spanId) ? ' at' : ''}`} key={i}>
          <span title={Object.entries(s.attrs).map(([k, v]) => `${k}=${v}`).join('\n')}><small>{s.service}</small>{s.name}</span>
          <em>{s.durMs.toFixed(1)} ms</em>
          <div><i style={{ left: `${(100 * (s.startMs - from)) / total}%`, width: `${Math.max(0.5, (100 * s.durMs) / total)}%` }} /></div>
        </div>
      ))}
    </div>
  )
}

function Facts({ list }) {
  return <dl className="facts">{list.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
}

export default function Inspector({ selected, trace, activeSpans, view, snap, onSelect, demo, telemetry, onReplay }) {
  const [mode, setMode] = useState('live')
  if (!selected) return <p className="muted small">Click a worker, an agent or a station on the canvas to see what it is doing.</p>
  const events = view.history
  let title = ''; let body = null; let mine = []
  if (selected.type === 'trace') {
    title = `Trace ${String(selected.id || '').slice(0, 16) || 'without an ID'}`
    body = trace ? <Trace trace={trace} active={activeSpans} /> : selected.event && !selected.id
      ? <p className="small">{selected.event.actor} → {selected.event.target}: {selected.event.detail}</p> : <p className="muted small">Loading…</p>
  } else if (selected.type === 'agent') {
    const a = view.byName.get(selected.id)
    title = selected.id
    mine = events.filter((e) => e.actor === selected.id || e.target === selected.id)
    body = a ? <Facts list={[['Kubernetes name', a.name], ['Namespace', a.namespace || 'unknown'], ['Worker pool', a.pool || 'none bound'], ['State', a.state], ['Last seen', ago(a.lastSeen)]]} />
      : <p className="muted small">Not an agent in the current view.</p>
  } else if (selected.type === 'pool') {
    const p = view.pools.find((x) => x.key === selected.id)
    title = selected.id
    mine = events.filter((e) => view.byName.get(e.actor)?.pool === selected.id)
    if (p) {
      const running = view.agents.filter((a) => a.pool === p.key)
      body = (
        <>
          <Facts list={[['Runtime', p.runtime || 'unknown'], ['Workers ready', `${p.ready}/${p.replicas}`],
            ['Slots', p.slots.known ? `${num(p.slots.used)} of ${num(p.slots.capacity)} (${pctText(pct(p.slots.used, p.slots.capacity))})` : 'unknown'],
            ['Bound agents', num(p.agentCount)], ...(p.counts ? [['Suspended', num(p.counts.suspended)], ['Idle', num(p.counts.idle)]] : [])]} />
          <h3>Holding a slot ({num(p.runningCount)})</h3>
          <div className="cores">
            {(p.using.length ? p.using.map((s) => s.agent || s.name) : running.filter((a) => a.sandboxes).slice(0, 60).map((a) => a.name))
              .map((n, i) => <button key={n + i} className="core" onClick={() => onSelect({ type: 'agent', id: n })}><i /><span>{n}</span></button>)}
            {p.runningCount === 0 && <span className="cores-empty">No agents running</span>}
          </div>
          {p.recent.length > 0 && (
            <>
              <h3>Last placed here ({p.recentTotal})</h3>
              <div className="cores">
                {p.recent.map((s) => (
                  <button key={s.name} className="core ghosted" title={`${s.name}, ${s.state === 'UNKNOWN' ? 'state not listed' : s.state.toLowerCase()}, ${ago(s.lastSeen)}`}
                    onClick={() => onSelect({ type: 'agent', id: s.agent })}><i /><span>{s.agent || s.name.slice(-6)}</span></button>
                ))}
              </div>
            </>
          )}
        </>
      )
    } else body = <p className="muted small">This pool is hidden by the filters.</p>
  } else {
    title = NODE_NAMES[selected.id] || selected.id
    mine = events.filter((e) => stations(e).includes(selected.id))
    const cats = NODE_POLICIES[selected.id]
    const policies = cats ? snap.policies.filter((p) => cats.includes(p.category)) : []
    body = cats ? (
      <ul className="policies">
        {policies.map((p, i) => <li key={p.name + i}><b>{p.name}</b><span>{p.category}</span></li>)}
        {policies.length === 0 && <li className="muted">No policy resource.</li>}
      </ul>
    ) : selected.id === 'allow' || selected.id === 'block' ? (
      <p className="muted small">{snap.egressPolicies.length ? `EgressPolicies: ${snap.egressPolicies.join(', ')}` : 'No EgressPolicy resources. Verdicts come from atenet-egress.'}</p>
    ) : null
  }
  return (
    <div className="inspector">
      <header><h2>{title}</h2><button className="ghost" onClick={() => onSelect(null)}>Clear</button></header>
      {selected.type === 'agent' && (
        <div className="seg modes" role="tablist" aria-label="Agent views">
          <button role="tab" aria-selected={mode === 'live'} className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Live</button>
          <button role="tab" aria-selected={mode === 'history'} className={mode === 'history' ? 'on' : ''} onClick={() => setMode('history')}>Replay history</button>
        </div>
      )}
      {selected.type === 'agent' && mode === 'history' ? (
        demo ? <p className="muted small">History is live cluster data and is closed during the simulated scenario.</p>
          : !telemetry ? <p className="warn small">ClickHouse is not connected, so there is no history to list.</p>
            : <AgentRuns key={selected.id} agent={selected.id} onReplay={onReplay} />
      ) : (
        <>
      {body}
      {selected.type === 'trace' && selected.id && (
        <p><button className="whole-trace" data-wholetrace onClick={() => openWholeTrace(selected.id, selected.event?.spanId)} title="Who started this trace, and every record under it">Open whole trace</button></p>
      )}
      {selected.type !== 'trace' && (
        <>
          <h3>Latest events</h3>
          <Stream events={mine} onSelect={onSelect} limit={20} />
        </>
      )}
        </>
      )}
    </div>
  )
}
