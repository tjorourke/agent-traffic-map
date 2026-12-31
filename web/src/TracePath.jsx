// The directed trace path on the floors, in the colour of the agent that made
// each call. A refused call ends in a red cross and is dashed from there to where
// it was going; one that skipped agentgateway is dashed amber, or red if blocked. locate(ref) gives the box of a
// component as [x, y, halfWidth, halfHeight], or null when a view has no box.

import { rounded, spaced } from './routes.js'
import { inked } from './Identity.jsx'

const callerOf = (hop) => hop.agent || hop.points.find((p) => p.startsWith('agent:'))?.slice(6) || ''

// Where the line from a box centre towards another point leaves the box.
function edge([x, y, hw, hh], [tx, ty]) {
  const dx = tx - x; const dy = ty - y
  const t = Math.min(1, hw / Math.abs(dx || 1e-6), hh / Math.abs(dy || 1e-6))
  return [x + dx * t, y + dy * t]
}

const head = ([ax, ay], [bx, by], size) => {
  const a = Math.atan2(by - ay, bx - ax)
  const p = (d, w) => [bx - d * Math.cos(a) + w * Math.sin(a), by - d * Math.sin(a) - w * Math.cos(a)]
  return `M${bx},${by}L${p(size, size * 0.5)}L${p(size, -size * 0.5)}Z`
}

// Just before the end of a line, so a mark there is clear of the card.
const short = ([ax, ay], [bx, by]) => {
  const n = Math.hypot(ax - bx, ay - by) || 1
  return [bx + ((ax - bx) / n) * 10, by + ((ay - by) / n) * 10]
}

// locate answers HIDDEN for a card under another floor. Both legs that touch it
// are dropped, so nothing points at it or jumps over it to the next card.
export const HIDDEN = 'hidden'

// A card calls can pass through: its two legs use different points on it.
const GATES = new Set(['auth', 'guard'])
const STEPS = 24
const BOWS = [0, 50, 100, 160, 230, 320, 430]

const quad = (a, c, b) => Array.from({ length: STEPS + 1 }, (_, i) => {
  const t = i / STEPS
  return [0, 1].map((k) => (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * c[k] + t * t * b[k])
})

// One leg as a polyline. Into a gate it lands left of centre and out of it it
// leaves right of centre, and it bows to whichever side crosses fewest cards, so
// the outgoing and returning legs never lie on top of each other.
function leg(a, b, obstacles) {
  const anchor = (end, other, dx) => [end.box[0] + dx * end.box[2], end.box[1] + (other.box[1] < end.box[1] ? -end.box[3] : end.box[3])]
  const side = GATES.has(b.ref) ? -1 : GATES.has(a.ref) ? 1 : 0
  const p = GATES.has(a.ref) ? anchor(a, b, 0.55) : edge(a.box, b.box)
  const q = GATES.has(b.ref) ? anchor(b, a, -0.55) : edge(b.box, a.box)
  const others = obstacles.filter((o) => [a.box, b.box].every((x) => Math.abs(o[0] - x[0]) > 1 || Math.abs(o[1] - x[1]) > 1))
  const inside = ([x, y]) => others.some(([cx, cy, hw, hh]) => Math.abs(x - cx) < hw + 3 && Math.abs(y - cy) < hh + 3)
  let best; let score = Infinity
  for (const bow of BOWS) {
    for (const sign of bow ? (side ? [side, -side] : [-1, 1]) : [side || 1]) {
      // A leg at a gate always bows a little, so two straight ones cannot merge.
      const dx = sign * (bow || (side ? 26 : 0))
      const pts = quad(p, [(p[0] + q[0]) / 2 + dx, (p[1] + q[1]) / 2], q)
      const hits = pts.filter((x, i) => i > 1 && i < STEPS - 1 && inside(x)).length
      const cost = hits * 1000 + Math.abs(dx) + (side && sign !== side ? 300 : 0)
      if (cost < score) { best = pts; score = cost }
    }
  }
  return best
}

export function legs(points, locate, obstacles = [], router) {
  const found = points.map((ref) => ({ ref, box: locate(ref) })).filter((p) => p.box)
  return found.slice(1).flatMap((b, i) => {
    const a = found[i]
    if (a.box === HIDDEN || b.box === HIDDEN) return []
    // A router draws right-angled lines; without one a leg is a single bow.
    const corners = router?.(a, b)
    const pts = corners ? spaced(corners, STEPS) : leg(a, b, obstacles)
    return [{ pts, d: corners ? rounded(corners) : `M${pts.join('L')}`, tail: corners ? corners.at(-2) : pts[STEPS - 2], from: a.ref, to: b.ref }]
  })
}

// part: 'lines' sits beneath the cards, 'badges' above them.
export default function TracePath({ path, locate, part = 'all', covered = () => false, obstacles, historical, router, only, trails }) {
  if (!path) return null
  const used = []
  return (
    <g className={`trace-path${historical ? ' historical' : ''}${trails ? ' trails' : ''}`} aria-hidden="true">
      {path.hops.filter((hop) => !only || hop.key === path.current.key).map((hop, at0) => {
        const now = !historical && !trails && hop.key === path.current.key
        const draw = trails && router ? (a, b) => router(a, b, at0 + 1) : router
        const list = legs(hop.points, locate, obstacles, draw)
        const refused = hop.outcome === 'blocked'
        const rest = refused && hop.after ? legs([hop.points.at(-1), hop.after], locate, obstacles, draw) : []
        if (!list.length) return null
        const d = list.map((l) => l.d).join('')
        // The badge sits on the last leg, the one that tells hops apart, and
        // slides along its own line to stay off cards and other badges. A line
        // with no clear point left has its number set just beside it.
        const free = (p) => !used.some((u) => Math.hypot(u[0] - p[0], u[1] - p[1]) < 27)
        const spots = [0, 18, -18, 32, -32].flatMap((off) => [...list].reverse().flatMap(({ pts }) => [12, 9, 15, 6, 18, 4, 20].map((i) => {
          const [a, b] = [pts[i - 1], pts[i + 1]]
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
          return [pts[i][0] - ((b[1] - a[1]) / length) * off, pts[i][1] + ((b[0] - a[0]) / length) * off]
        })))
        const at = spots.find((p) => free(p) && !covered(p)) || spots.find(free) || list[list.length - 1].pts[12]
        used.push(at)
        return (
          <g key={hop.key} className={`hop ${hop.outcome}${now ? ' now' : ''}${hop.bypass ? ' bypass' : ''}`} style={inked(callerOf(hop))} data-hop-agent={callerOf(hop)}>
            {part !== 'badges' && (
              <>
                <path className="line" d={d} {...(now ? { 'data-mv': `now:${hop.key}`, 'data-rate': 0.8, 'data-state': 'hi', 'data-who': callerOf(hop), 'data-deny': refused ? '1' : undefined } : {})} />
                {rest.length > 0 && <path className="line after" d={rest.map((l) => l.d).join('')} />}
                {list.map(({ pts, tail, from, to }, i) => <path key={i} className={`arrow${refused && i === list.length - 1 ? ' stopped' : ''}`} data-from={from} data-to={to} d={head(tail, pts[STEPS], Math.min(now ? 8 : 6, Math.hypot(pts[STEPS][0] - tail[0], pts[STEPS][1] - tail[1]) + 2))} />)}
                {refused && <g className="deny" transform={`translate(${short(list.at(-1).tail, list.at(-1).pts[STEPS])})`}><circle r="7" /><path d="M-2.700,-2.700L2.700,2.700M2.700,-2.700L-2.700,2.700" /></g>}
              </>
            )}
            {part !== 'lines' && (
              <g className="badge" transform={`translate(${at})`}>
                <circle r={now ? 9 : 8} />
                <text y="4.5">{hop.outcome === 'blocked' && now ? '✕' : hop.n}</text>
              </g>
            )}
          </g>
        )
      })}
    </g>
  )
}
