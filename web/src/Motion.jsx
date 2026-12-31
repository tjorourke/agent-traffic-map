// Movement along the paths that are already drawn. One canvas over (or under) the
// SVG: every path marked data-mv gets dots that travel it in the direction of the
// request, so the lines stay whole and still and only the dots move.
//   data-mv      the path's key
//   data-rate    dots per second while nothing new arrives (0 for none)
//   data-who, data-targets   which new events belong to it
//   data-state   'hi' brighter, 'lo' nearly gone
//   data-deny    dots stop at the end with a red flash
//   data-reply   an allowed request may send a pulse back
import { useEffect, useRef } from 'react'

const SPEED = 150 // px a second
const SLOW = 105 // in Present
const PER_LINE = 2
const PER_HI = 3
const MOST = 70 // dots on screen, however many lines there are

// The points of a path, worked out from its d rather than asked of the browser:
// getPointAtLength on every redrawn path costs hundreds of milliseconds a step.
// The paths here use only M, L, H, V, C and Q, all absolute.
const CURVE = 14 // straight pieces a curve is cut into
function flatten(d) {
  const at = []; const run = []
  let x = 0; let y = 0; let len = 0
  const to = (nx, ny, jump) => {
    if (!jump) len += Math.hypot(nx - x, ny - y)
    x = nx; y = ny
    at.push([x, y]); run.push(len)
  }
  for (const [, cmd, args] of d.matchAll(/([MLHVCQ])([^MLHVCQ]*)/g)) {
    const n = (args.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number)
    if (cmd === 'M') to(n[0], n[1], true)
    else if (cmd === 'L') for (let i = 0; i < n.length; i += 2) to(n[i], n[i + 1])
    else if (cmd === 'H') to(n[0], y)
    else if (cmd === 'V') to(x, n[0])
    else {
      const from = [x, y]
      const pts = cmd === 'C' ? [from, [n[0], n[1]], [n[2], n[3]], [n[4], n[5]]] : [from, [n[0], n[1]], [n[2], n[3]]]
      for (let i = 1; i <= CURVE; i++) {
        const t = i / CURVE
        let p = pts
        while (p.length > 1) p = p.slice(1).map((b, k) => [p[k][0] + (b[0] - p[k][0]) * t, p[k][1] + (b[1] - p[k][1]) * t])
        to(p[0][0], p[0][1])
      }
    }
  }
  return { at, run, len }
}

const cache = new Map()
function samples(el) {
  const d = el.getAttribute('d')
  let pts = cache.get(d)
  if (!pts) {
    if (cache.size > 1500) cache.clear()
    cache.set(d, pts = flatten(d))
  }
  return pts
}
// The point a fraction k of the way along.
const point = ({ at, run, len }, k) => {
  const want = Math.max(0, Math.min(1, k)) * len
  let lo = 0; let hi = run.length - 1
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (run[mid] < want) lo = mid; else hi = mid }
  const f = run[hi] > run[lo] ? (want - run[lo]) / (run[hi] - run[lo]) : 0
  return [at[lo][0] + (at[hi][0] - at[lo][0]) * f, at[lo][1] + (at[hi][1] - at[lo][1]) * f]
}

export default function Motion({ root, on, slow, events = [], beat = '' }) {
  const canvas = useRef(null)
  const state = useRef({ dots: [], flashes: [], due: new Map(), paths: [], scanned: 0 })
  const seen = useRef(null)
  const live = useRef({})
  live.current = { slow }

  const scan = () => {
    state.current.scanned = performance.now()
    state.current.paths = root.current ? [...root.current.querySelectorAll('path[data-mv]')].filter((p) => p.getClientRects().length) : []
  }

  // A new event sends one bright dot down its own path at once.
  useEffect(() => {
    const first = seen.current === null
    if (first) seen.current = new Set()
    const fresh = events.filter((e) => !seen.current.has(`${beat}|${e.id}`))
    for (const e of fresh) seen.current.add(`${beat}|${e.id}`)
    if (seen.current.size > 4000) seen.current = new Set(events.map((e) => `${beat}|${e.id}`))
    if (!on || first) return
    scan()
    for (const e of fresh.slice(-12)) {
      const mine = state.current.paths.filter((p) => p.dataset.who === e.actor && (p.dataset.targets || '').split('|').includes(e.target))
      const path = mine.find((p) => p.dataset.state === 'hi' && !!p.dataset.deny === !!e.denied) || mine.find((p) => !!p.dataset.deny === !!e.denied) || mine[0]
      if (path) state.current.dots.push({ key: path.dataset.mv, k: 0, fresh: true, deny: !!e.denied, reply: !e.denied && !!path.dataset.reply })
    }
  })

  useEffect(() => {
    const el = canvas.current
    const ctx = el.getContext('2d')
    const s = state.current
    const clear = () => ctx.clearRect(0, 0, el.width, el.height)
    el.__dots = () => []
    if (!on) { s.dots = []; s.flashes = []; clear(); return undefined }
    let frame; let last
    let shown = []
    el.__dots = () => shown
    const draw = (now) => {
      frame = requestAnimationFrame(draw)
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0)
      last = now
      if (now - s.scanned > 300) scan()
      const dpr = window.devicePixelRatio || 1
      const [w, h] = [el.clientWidth, el.clientHeight]
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr) }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const byKey = new Map(s.paths.filter((p) => p.isConnected).map((p) => [p.dataset.mv, p]))
      const speed = live.current.slow ? SLOW : SPEED
      const alive = new Map()
      for (const d of s.dots) if (!d.back) alive.set(d.key, (alive.get(d.key) || 0) + 1)
      // Ambient traffic, at a rate in proportion to the calls on each path.
      for (const [key, p] of byKey) {
        const rate = Number(p.dataset.rate) * (live.current.slow ? 0.7 : 1)
        if (!rate || p.dataset.state === 'lo') continue
        const hi = p.dataset.state === 'hi'
        const due = s.due.get(key)
        // A new path starts somewhere along its interval, so they do not move in step.
        if (due === undefined) { s.due.set(key, now + Math.random() * (hi ? 900 : 1000 / rate)); continue }
        if (now < due) continue
        s.due.set(key, now + (1000 / (hi ? Math.max(rate, 0.8) : rate)) * (0.7 + Math.random() * 0.6))
        if ((alive.get(key) || 0) >= (hi ? PER_HI : PER_LINE) || s.dots.length >= MOST) continue
        s.dots.push({ key, k: 0, deny: !!p.dataset.deny, reply: !!p.dataset.reply && Math.random() < 0.35 })
      }
      const view = el.getBoundingClientRect()
      const matrix = new Map()
      const place = (p, pts, k) => {
        let m = matrix.get(p)
        if (!m) matrix.set(p, m = p.getScreenCTM())
        const [x, y] = point(pts, k)
        return m ? [m.a * x + m.c * y + m.e - view.left, m.b * x + m.d * y + m.f - view.top] : [x, y]
      }
      const next = []
      shown = []
      for (const d of s.dots) {
        const p = byKey.get(d.key)
        if (!p) continue
        const pts = samples(p)
        d.k += (dt * speed * (d.back ? 1.3 : 1)) / Math.max(1, pts.len)
        if (d.k >= 1) {
          if (d.back) continue
          const [x, y] = place(p, pts, 1)
          if (d.deny) s.flashes.push({ x, y, at: now })
          else if (p.dataset.hit) arrive(root.current, p.dataset.hit)
          if (d.reply) next.push({ key: d.key, k: 0, back: true, fresh: d.fresh })
          continue
        }
        next.push(d)
        const hi = p.dataset.state === 'hi' || d.fresh
        const alpha = p.dataset.state === 'lo' && !d.fresh ? 0.1 : d.back ? 0.75 : 1
        const [x, y] = place(p, pts, d.back ? 1 - d.k : d.k)
        const colour = getComputedStyle(p).stroke
        const r = d.back ? 2.2 : hi ? 3.2 : 2.3
        ctx.globalAlpha = alpha
        ctx.fillStyle = colour
        ctx.strokeStyle = colour
        if (hi && !d.back) {
          ctx.globalAlpha = alpha * 0.2
          ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill()
          ctx.globalAlpha = alpha
        }
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7)
        if (d.back) { ctx.lineWidth = 1.3; ctx.stroke() } else ctx.fill()
        shown.push({ key: d.key, x, y, back: !!d.back })
      }
      s.dots = next
      const red = getComputedStyle(el).getPropertyValue('--block') || '#d32f2f'
      s.flashes = s.flashes.filter((f) => now - f.at < 500)
      for (const f of s.flashes) {
        const k = (now - f.at) / 500
        ctx.globalAlpha = 1 - k
        ctx.strokeStyle = red
        ctx.lineWidth = 2
        ctx.beginPath(); ctx.arc(f.x, f.y, 2.5 + 3.5 * k, 0, 7); ctx.stroke()
      }
      ctx.globalAlpha = 1
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame); s.dots = []; s.flashes = []; clear() }
  }, [on]) // eslint-disable-line react-hooks/exhaustive-deps

  return <canvas ref={canvas} className="motion" data-motion={on ? 'on' : 'off'} aria-hidden="true" />
}

// The row or card a dot reached lights for a moment.
function arrive(root, selector) {
  const el = root?.querySelector(selector)
  if (!el || el.classList.contains('arrived')) return
  el.classList.add('arrived')
  setTimeout(() => el.classList.remove('arrived'), 600)
}
