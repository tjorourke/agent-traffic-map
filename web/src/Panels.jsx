import { FLOWS, clock, num, visible, lifecycle, isNoise } from './lib.js'
import IdDot from './Identity.jsx'
import NoisePill from './Noise.jsx'
import ScopeBar from './ScopeBar.jsx'

const HOUR = 3600e3
const sum = (a) => a.reduce((x, y) => x + y, 0)

export function Heatmap({ events, now }) {
  const rows = new Map()
  const start = now - 24 * HOUR
  for (const e of events) {
    const t = new Date(e.ts).getTime()
    if (t < start || t > now) continue
    const name = e.flowType === 'substrate' || e.stage !== 'substrate' ? e.actor : e.target
    if (!rows.has(name)) rows.set(name, Array(24).fill(0))
    rows.get(name)[Math.min(23, Math.floor((t - start) / HOUR))]++
  }
  const top = [...rows].sort((a, b) => sum(b[1]) - sum(a[1])).slice(0, 14)
  const max = Math.max(1, ...top.flatMap(([, v]) => v))
  return (
    <>
      <p className="muted small">Events per hour over the last 24 hours, busiest first.</p>
      {top.length === 0 && <p className="muted small">No events in this window.</p>}
      {top.map(([name, cells]) => (
        <div className="heat" key={name}>
          <span title={name}>{name}</span>
          <div>
            {cells.map((v, i) => (
              <i key={i} title={`${name}: ${v} events, ${clock(start + i * HOUR)} to ${clock(start + (i + 1) * HOUR)}`}
                style={v ? { background: 'var(--llm)', opacity: 0.3 + 0.7 * Math.sqrt(v / max) } : undefined} />
            ))}
          </div>
          <em>{sum(cells)}</em>
        </div>
      ))}
    </>
  )
}

const VERDICTS = { allow: '✓ Allowed', block: '✕ Denied', error: '! Error', info: 'Info' }

export function Stream({ events: every, traceId, onSelect, off, noise, scope, limit = 80 }) {
  const events = every.filter((e) => (!scope.agent || e.actor === scope.agent) && (!scope.trace || e.traceId === scope.trace))
  const chatter = noise ? events.filter(isNoise).length : 0
  const rows = (noise?.hide ? events.filter((e) => !isNoise(e)) : events).slice(-limit).reverse()
  return (
    <div className="stream">
      <ScopeBar scope={scope} />
      <NoisePill noise={noise} count={chatter} />
      {rows.length === 0 && <p className="muted small">No events yet.</p>}
      {rows.map((e) => (
        <button key={e.id} data-verdict={e.verdict} className={`ev flow-${e.flowType}${traceId && e.traceId === traceId ? ' on' : ''}${off && !visible(e, off) ? ' flow-off' : ''}`}
          onClick={() => onSelect(e)}>
          <time>{clock(e.ts)}</time>
          <span className="tag">{FLOWS[e.flowType]}</span>
          <span className="path"><IdDot name={e.actor} />{e.actor} → {e.target}</span>
          <span className="detail">{(e.detail || '').replace(`simulated: ${e.actor} `, 'simulated: ')}{e.bypass && <small className="bypass-chip">Bypassed agentgateway</small>}{e.policy ? <small>{e.policy}</small> : null}</span>
          <span className="meta">{e.latencyMs ? `${num(e.latencyMs)} ms` : ''}{e.tokens ? ` · ${num(e.tokens)} tok` : ''}</span>
          <span className={`verdict v-${lifecycle(e) ? 'lifecycle' : e.verdict}`}>{lifecycle(e) || VERDICTS[e.verdict]}</span>
        </button>
      ))}
    </div>
  )
}
