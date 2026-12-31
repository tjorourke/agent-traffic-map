// Usage and coverage: who called what, and how much of it we can actually see.
// Built from the events and snapshot on screen; a signal that has not arrived is
// reported as not observed, never assumed.
import NoisePill from './Noise.jsx'
import ScopeBar from './ScopeBar.jsx'
import { isBlocked, isNoise, isTraffic, num } from './lib.js'
import { Heatmap } from './Panels.jsx'
import { GATEWAY_KEY_NOTE, captureStatus, credentialPosture, gatewayKeyCount, isGatewayCall, serverFor, serverName, upstreamCount } from './audit.js'

function usage(events) {
  const agents = new Map()
  const servers = new Map()
  for (const e of events) {
    if (!isTraffic(e)) continue
    const call = isGatewayCall(e)
    const a = agents.get(e.actor) || { name: e.actor, calls: 0, denied: 0 }
    a.calls += call ? 1 : 0
    a.denied += isBlocked(e) ? 1 : 0
    agents.set(e.actor, a)
    if (e.flowType !== 'mcp' || e.hop.startsWith('sandbox>')) continue
    const s = servers.get(e.target) || { name: e.target, calls: 0, denied: 0, tools: new Map() }
    s.calls++
    s.denied += isBlocked(e) ? 1 : 0
    if (e.tool) s.tools.set(e.tool, (s.tools.get(e.tool) || 0) + 1)
    servers.set(e.target, s)
  }
  const top = (m) => [...m.values()].filter((x) => x.calls).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
  return { agents: top(agents), servers: top(servers) }
}

const Bar = ({ v, max }) => <span className="ubar"><i style={{ width: `${Math.max(3, (100 * v) / max)}%` }} /></span>
const Pill = ({ tone, children }) => <span className={`cpill ${tone}`}>{children}</span>

const TokenTable = ({ title, rows, name, id, onPick }) => (
  <>
    <h4>{title}</h4>
    {rows.length === 0 ? <p className="muted small">None.</p> : (
      <table className="tokens" data-tokens={id}>
        <thead><tr><th>Name</th><th>Input</th><th>Output</th><th>Total</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.namespace || ''}/${r.agent || ''}/${r.model || ''}`} data-row={name(r)}>
              <td>{onPick ? <button className="link" onClick={() => onPick(r)}>{name(r)}</button> : name(r)}</td>
              <td>{num(r.input)}</td><td>{num(r.output)}</td><td><b>{num(r.total)}</b></td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
  </>
)

const toServer = (e) => e.flowType === 'mcp' && !e.hop.startsWith('sandbox>')

export default function Usage({ events: every, snap: everything, mode, noise, windowLabel, tokens: allTokens, now, scope, onAgent, onServer }) {
  // Narrowed to one agent, or to the agents that called one MCP server or tool.
  const { agent, server, tool } = scope
  const matching = (e) => (!agent || e.actor === agent) && (!server || (toServer(e) && e.target === server && (!tool || e.tool === tool)))
  const names = agent ? new Set([agent]) : server ? new Set(every.filter(matching).map((e) => e.actor)) : null
  const events = names ? every.filter((e) => names.has(e.actor)) : every
  const counted = server ? events.filter(matching) : events
  const used = new Set(counted.filter(toServer).map((e) => e.target))
  const reached = (pod) => used.has(serverFor(everything, pod)) || used.has(serverName(pod))
  const snap = names ? { ...everything, agents: everything.agents.filter((a) => names.has(a.name)), posture: { ...everything.posture, exposures: (everything.posture?.exposures || []).filter((x) => (x.role === 'mcp' ? reached(x.name) : names.has(x.name))) } } : everything
  const tokens = names ? { ...allTokens, summary: allTokens.of(names) } : allTokens
  const chatter = events.filter(isNoise).length
  const { agents, servers } = usage(noise.hide ? counted.filter((e) => !isNoise(e)) : counted)
  const capture = captureStatus(events, snap, mode)
  const posture = credentialPosture(events, snap)
  const { egress, guard } = capture
  const key = gatewayKeyCount(snap)
  const partial = capture.unread.some((k) => k === 'pods' || k === 'modelconfigs' || k === 'agenttemplates')
  const maxAgent = Math.max(1, ...agents.map((a) => a.calls))
  const maxServer = Math.max(1, ...servers.map((s) => s.calls))
  const signal = (label, seen, configured, words) => (
    <li><span>{label}</span>{seen ? <Pill tone="ok">emitting</Pill> : <Pill tone="none">not yet observed</Pill>}<small>{words}{configured != null && ` · ${configured} ${configured === 1 ? 'policy' : 'policies'}`}</small></li>
  )
  return (
    <div className="usage" data-usage-scope={agent || ''}>
      <ScopeBar scope={scope} />
      <section className="ucol" data-usage="tokens" aria-label="LLM tokens">
        <h3>LLM tokens <em>{tokens.label}</em></h3>
        {tokens.note ? <p className="muted small">{tokens.note}</p> : (
          <>
            <p className="tokens-total"><b data-tokens="total">{num(tokens.summary.total.total)}</b> tokens in {num(tokens.summary.total.calls)} model {tokens.summary.total.calls === 1 ? 'call' : 'calls'}</p>
            <p className="muted small" data-tokens="split">{num(tokens.summary.total.input)} input, {num(tokens.summary.total.output)} output{server && !agent ? ` · all model calls of the agents that called ${server}` : ''}</p>
            {tokens.summary.total.unreported > 0 && <p className="muted small">{num(tokens.summary.total.unreported)} {tokens.summary.total.unreported === 1 ? 'call' : 'calls'} reported no usage and {tokens.summary.total.unreported === 1 ? 'is' : 'are'} not counted.</p>}
            <TokenTable id="namespaces" title="Total per namespace" rows={tokens.summary.namespaces} name={(r) => r.namespace || 'unknown'} />
            <TokenTable id="agents" title="Per agent" rows={tokens.summary.agents} name={(r) => r.agent} onPick={(r) => onAgent(r.agent)} />
            <TokenTable id="models" title="Per model" rows={tokens.summary.models} name={(r) => r.model || 'unknown'} />
          </>
        )}
        <p className="muted small">MCP servers report call counts only, so no tokens are given to them.</p>
      </section>
      <section className="ucol" data-usage="agents" aria-label="Top agents">
        <h3>Top agents <em>{windowLabel}</em></h3>
        <NoisePill noise={noise} count={chatter} />
        {agents.length === 0 && <p className="muted small">No calls in this window.</p>}
        <ul>
          {agents.slice(0, 8).map((a) => (
            <li key={a.name}><button onClick={() => onAgent(a.name)}>
              <b>{a.name}</b><Bar v={a.calls} max={maxAgent} />
              <small>{num(a.calls)} {a.calls === 1 ? 'call' : 'calls'}{a.denied ? <em> · {num(a.denied)} denied</em> : null}</small>
            </button></li>
          ))}
        </ul>
      </section>
      <section className="ucol" data-usage="mcp" aria-label="Top MCP servers and tools">
        <h3>Top MCP servers and tools</h3>
        {servers.length === 0 && <p className="muted small">No MCP calls in this window.</p>}
        <ul>
          {servers.slice(0, 6).map((s) => (
            <li key={s.name}>
              <button data-server={s.name} onClick={() => onServer(s.name)}>
                <b>{s.name}</b><Bar v={s.calls} max={maxServer} />
                <small>{num(s.calls)} {s.calls === 1 ? 'call' : 'calls'}{s.denied ? <em> · {num(s.denied)} denied</em> : null}</small>
              </button>
              {s.tools.size > 0 && (
                <span className="utools">
                  {[...s.tools].filter(([t]) => !tool || t === tool).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => <button key={t} data-tool={t} onClick={() => onServer(s.name, t)}><code>{t}</code> ×{num(n)}</button>)}
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="ucol" data-usage="capture" aria-label="Capture status">
        <h3>Egress capture</h3>
        <p className="cline">
          {!egress.sourceOk ? <Pill tone="bad">log source failing</Pill> : egress.unsynced.length ? <Pill tone="bad">egresspolicies not synced</Pill>
            : egress.capturing ? <Pill tone="ok">capturing</Pill> : <Pill tone="none">no records in window</Pill>}
          <code>atenet-egress</code> {num(egress.records)} records
        </p>
        {egress.unsynced.length > 0 && <p className="cwarn">WARNING: {egress.unsynced.join(', ')} not synced. Policy names and counts below may be incomplete.</p>}
        {!egress.sourceOk && <p className="cwarn">{egress.error}</p>}
        <p className="small muted">{egress.unsynced.length ? 'EgressPolicy objects unknown.' : egress.policies ? `egresspolicies synced · ${egress.policies} ${egress.policies === 1 ? 'object' : 'objects'}.` : 'egresspolicies synced · none exist, so verdicts come from atenet-egress alone.'}</p>
        <h4>External hosts captured ({num(egress.hosts.length)})</h4>
        <ul className="hosts">
          {egress.hosts.slice(0, 6).map((h) => <li key={h.host}><code>{h.host}</code><small>{h.allowed ? `${num(h.allowed)} allowed` : ''}{h.blocked ? <em> {num(h.blocked)} blocked</em> : null}</small></li>)}
          {egress.hosts.length === 0 && <li className="muted small">None in this window.</li>}
        </ul>
        <h3>Guardrails capture</h3>
        <ul className="signals">
          {signal('Prompt guard (agw.ai.guardrails)', guard.passed + guard.rejected > 0, guard.configured('Prompt guard'), `${num(guard.passed)} passed, ${num(guard.rejected)} rejected${guard.missing ? `, ${num(guard.missing)} model calls with no result` : ''}`)}
          {signal('Rate limits', guard.rate > 0, guard.configured('Rate limit'), `${num(guard.rate)} hits`)}
          {signal('Token budgets', guard.budget > 0, guard.configured('Budget'), `${num(guard.budget)} hits`)}
        </ul>
      </section>
      <section className="ucol" data-usage="credentials" aria-label="Credential injection posture">
        <h3>Credential injection posture</h3>
        <p className="small muted">
          {mode === 'party' ? 'Simulated pod templates and traffic.' : partial ? `Telemetry only for part of this: ${capture.unread.join(', ')} not readable with the app's RBAC.` : `Read from ${capture.checked.join(', ') || 'telemetry only'}, and from traffic. Names only, never a value.`}
        </p>
        {key.n > 0 && <p className="keynote" title={GATEWAY_KEY_NOTE}>{key.label}</p>}
        {key.n > 0 && <p className="small muted">{GATEWAY_KEY_NOTE}</p>}
        <ul className="posture">
          {posture.map((r) => (
            <li key={r.name} data-posture={r.name} data-level={r.level}>
              <button className="link" onClick={() => onAgent(r.name)}>{r.name}</button>
              {r.gatewayKey && <span className="cpill warn" title={GATEWAY_KEY_NOTE}>Gateway key in env</span>}
              {r.sees.size > 0 && <><Pill tone="bad">Other key in env or on calls</Pill><small>{[...r.sees].join('; ')}</small></>}
              {r.injected.size > 0 && <><Pill tone="ok">Injected at gateway</Pill><small>{[...r.injected].join('; ')}. The sandbox never sees it.</small></>}
              {r.level === 'ok' && r.injected.size === 0 && <Pill tone="none">no credential seen</Pill>}
            </li>
          ))}
          {posture.length === 0 && <li className="muted small">No credential records in this window.</li>}
        </ul>
        {capture.mcpPods.length > 0 && (
          <>
            <h4>Upstream secret in MCP server: {num(upstreamCount(snap))}</h4>
            <ul className="hosts">{capture.mcpPods.map((x) => <li key={`${x.name}${x.via}`}><code>{serverName(x.name)}</code><small>{x.via}</small></li>)}</ul>
          </>
        )}
      </section>
      <details className="ucol activity">
        <summary>Activity, last 24 hours</summary>
        <Heatmap events={events} now={now} />
      </details>
    </div>
  )
}
