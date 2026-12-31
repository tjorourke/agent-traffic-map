// Everything the focused agent did: who it is, what was injected for it, its
// tool, model, A2A and egress calls, then one timeline. Built only from the
// events already on screen. Names, scopes and metadata only, never a secret
// value.
import IdDot from './Identity.jsx'
import { LIFE, clock, isBlocked, isNoise, isTraffic, lifecycle, num, secondsSince } from './lib.js'
import NoisePill from './Noise.jsx'
import { credential, injected } from './drill.js'
import { destOf } from './flow.js'
import { GATEWAY_KEY_NOTE } from './audit.js'
import History from './History.jsx'

const DEST = { idp: 'workload-issuer', kc: 'sign-in-issuer', provider: 'k8s-credential-provider' }
const STEPS = 300 // newest entries listed in the timeline

const State = ({ state }) => <span className={`state-tag life-${state.toLowerCase()}`}>{LIFE[state] || '•'} {state}</span>

// Events with the same key make one row: its count, its latest time and whether any were refused.
function grouped(events, key) {
  const rows = new Map()
  for (const e of events) {
    const k = key(e)
    const row = rows.get(k) || { key: k, n: 0, blocked: 0, errors: 0, tokens: 0 }
    row.n++
    row.blocked += isBlocked(e) ? 1 : 0
    row.errors += e.verdict === 'error' ? 1 : 0
    row.tokens += e.tokens || 0
    row.e = e
    if (isBlocked(e)) row.reason = e.reason || e.detail
    rows.set(k, row)
  }
  return [...rows.values()]
}

const Status = ({ row, ok = 'Allowed' }) => (
  <span className={`dstatus ${row.blocked ? 'block' : row.errors ? 'warn' : 'ok'}`}>
    {row.blocked ? `✕ ${row.blocked} denied${row.n > row.blocked ? ` · ${row.n - row.blocked} ${ok.toLowerCase()}` : ''}` : row.errors ? `! ${row.errors} ${row.errors === 1 ? 'error' : 'errors'}` : `✓ ${ok}`}
  </span>
)

const Section = ({ id, title, count, children }) => (
  <section className="dsec" data-section={id} aria-label={title}>
    <h3>{title}{count != null && <b>{num(count)}</b>}</h3>
    <ul>{children}</ul>
  </section>
)

const Row = ({ row, children, note }) => (
  <li className={row?.blocked ? 'block' : row?.errors ? 'warn' : ''}>
    <div className="dmain">{children}{row?.n > 1 && <span className="times">×{num(row.n)}</span>}</div>
    {note && <div className="dnote">{note}</div>}
  </li>
)

// One event in words, for the timeline.
function describe(e) {
  if (!isTraffic(e)) {
    if (e.hop.startsWith('runtime>')) return { what: `${e.hop === 'runtime>run' ? 'agent run' : e.tool || e.target} (reported in sandbox)`, status: e.verdict === 'error' ? '! Error' : '• Recorded' }
    return { what: lifecycle(e) || e.detail || 'sandbox event', status: '' }
  }
  const dest = destOf(e)
  const what = dest === 'idp' || dest === 'kc' ? `${DEST[dest]}: identity check`
    : dest === 'provider' ? `${DEST[dest]}: ${credential(e)}`
      : dest === 'allow' || dest === 'block' ? `atenet-egress → ${e.target}`
        : `${e.flowType === 'a2a' ? 'A2A → ' : ''}${e.target}${e.tool ? ` · ${e.tool}` : ''}${e.task ? ` · ${e.task}` : ''}`
  const status = isBlocked(e) ? `✕ Denied${e.reason ? `: ${e.reason}` : ''}` : dest === 'idp' || dest === 'kc' ? '✓ Verified' : dest === 'provider' ? '✓ Issued' : e.verdict === 'error' ? '! Error' : '✓ Allowed'
  return { what, status }
}

const took = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : secondsSince(0, ms))

// Lifecycle states and calls in one list, oldest first. A state lasts until the
// next one; a call takes what was measured for it.
function chronology(timeline, events, now) {
  const at = (ts) => new Date(ts).getTime()
  const states = timeline.map((t, i) => {
    const end = i + 1 < timeline.length ? at(timeline[i + 1].ts) : at(now || Date.now())
    return { key: `s${i}:${t.ts}`, ts: t.ts, state: t.state, lasted: end > at(t.ts) ? took(end - at(t.ts)) : '' }
  })
  const calls = events.filter((e) => e.flowType !== 'substrate' && e.stage !== 'substrate')
    .map((e) => ({ key: e.id, ts: e.ts, e, lasted: e.latencyMs ? took(e.latencyMs) : '' }))
  return [...states, ...calls].sort((a, b) => at(a.ts) - at(b.ts))
}

function Identity({ focus, snap, posture }) {
  const { card, events } = focus
  const seen = events.filter((e) => e.identity).map((e) => e.identity)
  const spiffe = seen.findLast((x) => x.startsWith('spiffe://')) || card?.spiffe || ''
  const sa = card?.serviceAccount || seen.map((x) => /^system:serviceaccount:[^:]+:(.+)$/.exec(x)?.[1]).filter(Boolean).at(-1) || ''
  const pool = snap.pools.find((p) => `${p.namespace}/${p.name}` === card?.pool)
  const facts = [
    ['Namespace', card?.namespace || events.find((e) => e.atespace)?.atespace],
    ['Service account', sa],
    ['SPIFFE ID', spiffe],
    ['Runtime class', pool?.runtime],
  ]
  return (
    <section className="dsec" data-section="workload" aria-label="Workload identity">
      <h3>Workload identity</h3>
      <dl className="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className={v ? '' : 'muted'}>{v || 'not recorded'}</dd></div>)}</dl>
      {posture && (
        <div className="posture-line" data-posture={posture.name} data-level={posture.level}>
          {posture.gatewayKey && <p title={GATEWAY_KEY_NOTE}><span className="cpill warn">Gateway key in env</span> <span className="muted">{GATEWAY_KEY_NOTE}</span></p>}
          {posture.sees.size > 0 && <p><span className="cpill bad">Other key in env or on calls</span> {[...posture.sees].join('; ')}</p>}
          {posture.injected.size > 0 && <p><span className="cpill ok">Injected at gateway</span> {[...posture.injected].join('; ')}</p>}
        </div>
      )}
    </section>
  )
}

export default function Dossier({ focus, snap, noise, shield, posture, tokens, history, onReplay, onAgent, onInspect, onClose, bypass }) {
  const { name, card, state, since, now, timeline, callees, callers } = focus
  const chatter = focus.events.filter(isNoise).length
  const events = noise?.hide ? focus.events.filter((e) => !isNoise(e)) : focus.events
  const traffic = events.filter(isTraffic)
  const reported = events.filter((e) => e.hop.startsWith('runtime>') && e.hop !== 'runtime>run')

  const checks = grouped(traffic.filter((e) => e.issuer), (e) => `${e.issuer} ${e.identity || ''}`)
  const isInjected = injected(snap)
  const creds = grouped(traffic.filter(isInjected), (e) => `${e.flowType === 'cred' ? 'issued' : 'injected'} ${credential(e)} ${e.flowType === 'cred' ? '' : e.target}`)

  const calls = [...traffic.filter((e) => !e.hop.startsWith('sandbox>egress') && (e.flowType === 'mcp' || e.flowType === 'llm') && destOf(e) !== 'idp' && destOf(e) !== 'kc'), ...reported.filter((e) => e.flowType !== 'a2a')]
  const tools = grouped(calls, (e) => `${e.flowType} ${e.flowType === 'llm' ? e.model || e.target : e.target} ${e.tool || ''} ${e.hop.startsWith('runtime>')}`)
    .sort((a, b) => a.e.flowType.localeCompare(b.e.flowType) * -1)

  const a2a = grouped(traffic.filter((e) => e.flowType === 'a2a' && !e.hop.startsWith('sandbox>egress')), (e) => `${e.target} ${e.task || e.method || ''}`)
  const stateNow = new Map(callees.map((c) => [c.name, c.state]))
  const egress = grouped(traffic.filter((e) => e.hop.startsWith('sandbox>egress')), (e) => `${isBlocked(e)} ${e.target}`)
  const log = chronology(timeline, events, now)
  const empty = [!tools.length && 'tool', !a2a.length && 'A2A', !egress.length && 'egress'].filter(Boolean)
  const t = tokens.total

  return (
    <div className="dossier" aria-label={`Agent activity: ${name}`} data-focus={name}>
      <header className="dhead">
        <p><IdDot name={name} /><strong>{name}</strong><button onClick={onClose}>Close (Esc)</button></p>
        <p>
          <State state={state} />{since && <span className="for">for {secondsSince(since, now)}</span>}
          {card?.pool && <span className="where">{card.pool}</span>}
        </p>
      </header>
      <div className="dbody">
        {bypass.length > 0 && (
          <div className="dbypass" data-dossier-bypass role="note">
            <b>Bypassed agentgateway</b>
            <ul>{bypass.map((r) => <li key={`${r.host}${r.egress}`}><span className={`kind k-${r.kind}`}>{r.kind.toUpperCase()}</span> {r.host} ×{num(r.count)}, {r.egress === 'blocked' ? 'blocked by atenet-egress' : r.egress === 'unseen' ? 'no egress record' : 'let through by atenet-egress'}, last {new Date(r.last).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</li>)}</ul>
          </div>
        )}
        {history && <History key={name} name={name} state={state} history={history} onReplay={onReplay} />}
        {shield?.level === 'fail' && (
          <div className="dwarn" role="note">
            <b>Fails Part 7 hardening</b>
            <ul>{shield.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        )}
        <NoisePill noise={noise} count={chatter} />
        <Identity focus={focus} snap={snap} posture={posture} />

        {(checks.length + creds.length) > 0 && (
          <Section id="identity" title="Verified and injected" count={checks.length + creds.length}>
            {checks.map((r) => (
              <Row key={r.key} row={r} note={`${r.e.identity || 'identity verified'} · last ${clock(r.e.ts)}`}>
                <code>{r.e.issuer}</code>
                <span>{r.e.issuerType === 'signin' ? 'sign-in verified' : 'workload identity verified'}</span>
              </Row>
            ))}
            {creds.map((r) => (
              <Row key={r.key} row={r} note={[r.e.credential?.scope && `scope ${r.e.credential.scope}`, r.e.credential?.ttl && `lifetime ${r.e.credential.ttl}`, r.e.flowType !== 'cred' && `for ${r.e.target}`, r.blocked && r.reason, `last ${clock(r.e.ts)}`].filter(Boolean).join(' · ')}>
                <code>{r.e.flowType === 'cred' ? 'k8s-credential-provider' : 'agentgateway'}</code>
                <span>{r.blocked ? 'refused' : r.e.flowType === 'cred' ? 'issued' : 'injected'} <b>{credential(r.e)}</b></span>
              </Row>
            ))}
          </Section>
        )}

        {t.calls > 0 && (
          <p className="dtokens" data-tokens={t.total}><b>{num(t.total)}</b> LLM tokens <span className="muted">({num(t.input)} in, {num(t.output)} out, {num(t.calls)} {t.calls === 1 ? 'call' : 'calls'}{t.unreported ? `, ${num(t.unreported)} with no usage reported` : ''})</span></p>
        )}

        {tools.length > 0 && (
          <Section id="tools" title="MCP tools and LLMs" count={tools.length}>
            {tools.map((r) => (
              <Row key={r.key} row={r} note={[r.e.flowType === 'llm' && r.tokens && `${num(r.tokens)} tokens`, r.e.hop.startsWith('runtime>') && 'reported in sandbox, no gateway record', r.blocked && r.reason].filter(Boolean).join(' · ')}>
                <span className="kind">{r.e.flowType === 'llm' ? 'LLM' : 'MCP'}</span>
                <span><b>{r.e.flowType === 'llm' ? r.e.model || r.e.target : r.e.target}</b>{r.e.tool ? ` · ${r.e.tool}` : ''}</span>
                <Status row={r} />
              </Row>
            ))}
          </Section>
        )}

        {a2a.length > 0 && (
          <Section id="a2a" title="A2A agents called" count={a2a.length}>
            {a2a.map((r) => (
              <Row key={r.key} row={r} note={[r.e.task || r.e.method || r.e.detail, r.blocked && r.reason].filter(Boolean).join(' · ')}>
                <button className="link" data-callee={r.e.target} onClick={() => onAgent(r.e.target)}>{r.e.target}</button>
                <State state={stateNow.get(r.e.target) || 'Idle'} />
                <Status row={r} />
              </Row>
            ))}
          </Section>
        )}
        {callers.length > 0 && (
          <p className="callers">Called by {callers.map((c) => <button key={c.name} className="link" onClick={() => onAgent(c.name)}>{c.name}</button>)}</p>
        )}

        {egress.length > 0 && (
          <Section id="egress" title="Direct egress (atenet-egress)" count={egress.length}>
            {egress.map((r) => (
              <Row key={r.key} row={r} note={[r.e.reason || r.e.detail, r.e.policy, `last ${clock(r.e.ts)}`].filter(Boolean).join(' · ')}>
                <b>{r.e.target}</b>{r.e.bypass && <span className="bypass-chip">Bypassed agentgateway</span>}
                <Status row={r} />
              </Row>
            ))}
          </Section>
        )}
        {empty.length > 0 && <p className="dempty">No {empty.join(', ').replace(/, ([^,]+)$/, ' or $1')} calls up to this step.</p>}

        {log.length > 0 && (
          <Section id="timeline" title="Timeline" count={log.length}>
            {log.slice(-STEPS).map((row) => {
              if (row.state) return <li key={row.key} className={`dstep dstate life-${row.state.toLowerCase()}`}><time>{clock(row.ts)}</time><span className="what">{LIFE[row.state]} {row.state}</span><span className="lasted">{row.lasted}</span></li>
              const { what, status } = describe(row.e)
              return (
                <li key={row.key} className={`dstep ${isBlocked(row.e) ? 'block' : row.e.bypass ? 'warn' : ''}`}>
                  <time>{clock(row.ts)}</time><span className="what">{what}{row.e.bypass && <span className="bypass-chip" data-bypass-flag>Bypassed agentgateway</span>}{status && <em>{status}</em>}</span><span className="lasted">{row.lasted}</span>
                </li>
              )
            })}
          </Section>
        )}
        <button className="link inspect-link" onClick={onInspect}>Inspector and replay history</button>
      </div>
    </div>
  )
}
