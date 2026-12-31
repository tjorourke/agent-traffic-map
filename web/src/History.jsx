// An agent's recorded past, running or not: its lifecycle, its last actions
// newest first, and a replay of its most recent trace.
import { useState } from 'react'
import { isBlocked, num } from './lib.js'

const when = (ts) => new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const KIND = { llm: 'LLM', mcp: 'MCP', tool: 'Tool', a2a: 'A2A', called: 'A2A in', egress: 'Egress', cred: 'Credential' }
const SHOWN = 8

function words(a) {
  if (a.kind === 'llm') return [a.model || a.target, a.tokens ? `${num(a.tokens)} tokens` : 'tokens not reported']
  if (a.kind === 'mcp') return [a.tool ? `${a.tool} on ${a.target}` : a.target, a.tool ? '' : a.detail]
  if (a.kind === 'tool') return [a.tool || a.target, 'built into the agent']
  if (a.kind === 'called') return [`called by ${a.target}`, a.detail]
  return [a.target, a.detail]
}

const verdict = (a) => (isBlocked(a) ? ['block', 'denied'] : a.verdict === 'error' ? ['warn', 'error'] : a.verdict === 'info' ? ['none', 'recorded'] : ['ok', 'allowed'])

export default function History({ name, state, history, onReplay }) {
  const [all, setAll] = useState(false)
  const { data, error, loading } = history
  const mine = data?.agents[name]
  const actions = mine?.actions || []
  return (
    <section className="dsec history" data-section="history" aria-label="Recorded history">
      <h3>Last actions, past 30 days{mine && <b>{num(mine.total)}</b>}</h3>
      {error && <p className="warn small">History unavailable: {error}</p>}
      {loading && !data && <p className="muted small">Reading history…</p>}
      {data && (
        <>
          <p className="life-facts" data-lifecycle>
            {mine?.lastRun ? <>Last ran {when(mine.lastRun)}. </> : <>No run recorded. </>}
            {mine?.lastSuspended
              ? <>Last suspended {when(mine.lastSuspended)}. The telemetry records no reason.</>
              : state === 'Suspended' ? <>No suspend is recorded in this window.</> : null}
          </p>
          {mine?.traceId && (
            <p><button className="replay-journey" data-replay-journey onClick={() => onReplay(name, mine.traceId)}>Replay journey</button> <span className="muted small">most recent trace, {when(mine.traceAt)}</span></p>
          )}
          {actions.length === 0 ? <p className="dempty">No recorded activity</p> : (
            <ul>
              {actions.slice(0, all ? actions.length : SHOWN).map((a, i) => {
                const [what, extra] = words(a)
                const [tone, said] = verdict(a)
                return (
                  <li key={`${a.ts}:${i}`} data-action={a.kind} className={tone === 'block' ? 'block' : ''}>
                    <div className="dmain"><span className="kind">{KIND[a.kind] || a.kind}</span><span><b>{what}</b></span>{a.bypass && <span className="bypass-chip">Bypassed agentgateway</span>}<span className={`dstatus ${tone}`}>{said}</span></div>
                    <div className="dnote">{[when(a.ts), extra].filter(Boolean).join(' · ')}</div>
                  </li>
                )
              })}
            </ul>
          )}
          {actions.length > SHOWN && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show the last ${num(actions.length)}`}</button>}
          {mine && mine.gatewayEgress + mine.discovery > 0 && (
            <p className="muted small">Not listed: {num(mine.gatewayEgress)} sandbox connections to agentgateway and kagent, {num(mine.discovery)} tool list requests.</p>
          )}
        </>
      )}
    </section>
  )
}
