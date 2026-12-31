// Actor to worker pressure: how many of the worker slots actors hold now, with
// the recent history beneath. Green below 70%, amber to 89%, red from 90%.
import { num } from './lib.js'

export const band = (share) => (share >= 0.9 ? 'red' : share >= 0.7 ? 'amber' : 'green')

const R = 30
const point = (share, r = R) => {
  const a = Math.PI * (1 - share)
  return [(40 + r * Math.cos(a)).toFixed(2), (38 - r * Math.sin(a)).toFixed(2)]
}
const arc = (from, to) => `M${point(from)}A${R},${R} 0 0 1 ${point(to)}`

export default function Dial({ used, capacity, samples, evicting, snapshotting, label }) {
  const share = capacity ? Math.min(1, used / capacity) : 0
  const tone = band(share)
  const word = tone === 'red' ? (evicting || snapshotting ? 'Evicting' : 'Saturated') : tone === 'amber' ? (snapshotting ? 'Snapshotting' : 'Pressure') : 'Headroom'
  const spark = samples.map((v, i) => `${(i / Math.max(1, samples.length - 1)) * 100},${22 - Math.min(1, v) * 20}`).join(' ')
  return (
    <div className={`dial ${tone}`} data-band={tone} role="meter" aria-label="Actor to worker pressure" aria-valuemin="0" aria-valuemax={capacity || 0} aria-valuenow={used || 0}
      title={`${label}: ${num(used)} of ${num(capacity)} worker slots held`}>
      <svg className="gauge" viewBox="0 0 80 46" aria-hidden="true">
        <path className="arc green" d={arc(0, 0.69)} />
        <path className="arc amber" d={arc(0.71, 0.89)} />
        <path className="arc red" d={arc(0.91, 1)} />
        <g className="needle" style={{ transform: `rotate(${share * 180}deg)`, transformOrigin: '40px 38px' }}>
          <path d="M40,35.5L15,38L40,40.5Z" />
          <circle cx="40" cy="38" r="4" />
        </g>
      </svg>
      <div className="dial-text">
        <span>Actor → Worker pressure</span>
        <strong>{num(used)}<small>/{num(capacity)}</small> <em>{word}</em></strong>
        <svg className="spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" x2="100" y1={22 - 0.7 * 20} y2={22 - 0.7 * 20} />
          <line x1="0" x2="100" y1={22 - 0.9 * 20} y2={22 - 0.9 * 20} />
          {samples.length > 1 && <polyline points={spark} />}
        </svg>
      </div>
    </div>
  )
}
