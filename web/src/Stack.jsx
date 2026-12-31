// The exploded view: the same events drawn as three stacked floors. SVG draws
// the slabs, rails and tiles with a fixed front-on projection, so every endpoint is
// computed, not measured.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import TracePath, { HIDDEN } from './TracePath.jsx'
import { FLOORS, bounds, layoutFor, minGaps, occluded, onFloor, ordered, projector, row, stickySlots } from './stackLayout.js'
import { rounded, route3d } from './routes.js'
import Glyph from './Icons.jsx'
import { inked } from './Identity.jsx'
import Motion from './Motion.jsx'
import { useMedia } from './useMedia.js'
import { mesh, rates } from './paths.js'
import { STAGE_CATS, pct, route } from './model.js'
import { friendly, isBlocked, lifeOf, num, visible } from './lib.js'
import { blockedAt } from './model.js'

export { FLOORS }

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const unique = (l) => [...new Set(l)]
const NARROW = '(max-width: 720px)'
const RAISE = [-800, 420] // the range of the height sliders
const clamp01 = (v) => Math.max(0, Math.min(1, v))

// A title too long for its tile goes on two lines, split at a hyphen.
function lines(title, chars, wrap) {
  if (title.length <= chars) return [title]
  const cuts = [...title.matchAll(/[- ]/g)].map((m) => m.index + 1)
    .filter((i) => i <= wrap && title.length - i <= wrap)
  // A single word just over the width still fits in the smaller type.
  if (!cuts.length) return [title.length <= wrap ? title : cut(title, wrap)]
  const i = cuts.reduce((a, b) => (Math.abs(b - title.length / 2) < Math.abs(a - title.length / 2) ? b : a))
  return [title.slice(0, i), title.slice(i)]
}

const PILLS = { allow: 'allow', block: 'block', identity: 'idp', key: 'inject' }

// flash marks a fresh event: the border lights up and a small pill sits on the corner.
function Tile({ at, w, h = 26, mark, rows = [], refusal, title, sub, cls = '', onClick, tip, progress, flash, icon, big, small, state, marks, chips, id, who }) {
  const [x, y] = at
  const inset = icon ? (sub ? 22 : 20) : who ? 14 : 0
  const mid = w / 2 + inset / 2
  // A phone's type is smaller, so more of a name fits.
  const chars = Math.floor((w - 12 - inset) / (big ? 11.4 : small ? 8.8 : 10))
  const wrap = Math.floor((w - 8 - inset) / (big ? 10.4 : small ? 8.6 : 9))
  // A tile with a subtitle has no room for a second title line, and is wide enough not to need one.
  const text = sub || chips ? [title] : lines(title, chars, wrap)
  const pill = flash && PILLS[flash.kind]
  const pw = pill ? 18 : 0
  return (
    <g className={`tile ${cls}`} style={who && inked(who)} data-tile={id} transform={`translate(${x - w / 2},${y - h / 2})`} onClick={onClick}
      {...(onClick ? { role: 'button', tabIndex: 0, onKeyDown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick()) } : {})}>
      <title>{tip || title}</title>
      <ellipse className="contact" cx={w / 2} cy={h + 2} rx={w * 0.46} ry="5" />
      <rect className="halo" x="-2.5" y="-2.5" width={w + 5} height={h + 5} rx="10" />
      <rect className="face" width={w} height={h} rx="9" />
      {who && <circle className="id-mark" data-id-dot={who} style={inked(who)} cx="15" cy={h / 2} r="5" />}
      {icon && <g className="tile-icon" transform={`translate(8,${sub ? h / 2 - 10 : h / 2 - 9})`}><Glyph name={icon} size={18} /></g>}
      {chips && small
        ? (
          // A phone's check: the same parts in a card a third of the size.
          <>
            <g className="gate-glyph" transform="translate(10,10)"><rect width="28" height="28" rx="9" /><g transform="translate(6,6)"><Glyph name={id} size={16} /></g></g>
            <text x="46" y="23" className="gate-title">{title}</text>
            {sub && <text x="46" y="38" className="sub">{cut(sub, Math.floor((w - 52) / 6.2))}</text>}
            {refusal
              ? <text x="12" y="58" className="gate-reason">{cut(refusal.reason, Math.floor((w - 24) / 6.8))}</text>
              : rows.slice(0, chips.length ? 1 : 2).map((name, i) => <text key={name} x="12" y={58 + i * 16} className="gate-policy">{cut(name, Math.floor((w - 24) / 6.6))}</text>)}
            {chips.map((c, i) => {
              const cw = (w - 20 - 6 * (chips.length - 1)) / chips.length
              return (
                <g key={c.id} className={`tile chipnode${c.cls}`} data-tile={c.id} transform={`translate(${10 + i * (cw + 6)},${h - 32})`} role="button" tabIndex={0}
                  onClick={(e) => { e.stopPropagation(); c.onClick() }} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), e.stopPropagation(), c.onClick())}>
                  <title>{c.tip}</title>
                  <rect className="face" width={cw} height="24" rx="12" />
                  <text x={cw / 2} y="16">{c.id === 'provider' ? 'k8s-credential-provider' : c.name}</text>
                </g>
              )
            })}
          </>
        )
        : chips
        ? (
          <>
            <g className="gate-glyph" transform="translate(16,16)"><rect width="38" height="38" rx="11" /><g transform="translate(8,8)"><Glyph name={id} size={22} /></g></g>
            <text x="66" y="33" className="gate-title">{title}</text>
            {sub && <text x="66" y="54" className="sub">{sub}</text>}
            {refusal
              ? <><text x="12" y="92" className="gate-policy">{cut(refusal.policy, Math.floor((w - 24) / 10.6))}</text><text x="12" y="118" className="gate-reason">{cut(refusal.reason, Math.floor((w - 24) / 10))}</text></>
              : rows.map((name, i) => <text key={name} x="12" y={87 + i * 23} className="gate-policy">{cut(name, Math.floor((w - 24) / 10.3))}</text>)}
            {chips.map((c, i) => {
              const cw = (w - 20 - 8 * (chips.length - 1)) / chips.length
              return (
                <g key={c.id} className={`tile chipnode${c.cls}`} data-tile={c.id} transform={`translate(${10 + i * (cw + 8)},${h - 46})`} role="button" tabIndex={0}
                  onClick={(e) => { e.stopPropagation(); c.onClick() }} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), e.stopPropagation(), c.onClick())}>
                  <title>{c.tip}</title>
                  <rect className="face" width={cw} height="34" rx="10" />
                  <text x={cw / 2} y="23" className={c.id.length * 9.4 > cw - 10 ? 'tight' : undefined}>{c.id === 'provider' ? 'k8s-credential-provider' : c.name}</text>
                </g>
              )
            })}
          </>
        )
        : (
          <>
            {text.length === 1
              ? <text className={!sub && text[0].length > chars ? 'wrapped' : undefined} x={mid} y={sub ? h / 2 - 4 : h / 2 + 6}>{text[0]}</text>
              : text.map((l, i) => <text key={i} className="wrapped" x={mid} y={h / 2 - 3 + i * (big ? 19 : 17)}>{l}</text>)}
            {sub && <text x={mid} y={h / 2 + 18} className="sub">{sub}</text>}
          </>
        )}
      {progress != null && progress < 100 && <rect className="bar" x="6" y={h - 3.5} height="2" rx="1" style={{ width: ((w - 12) * progress) / 100 }} />}
      {mark && (
        <g className={`gate-mark ${mark}`} transform={`translate(${w - 6},6)`}>
          <circle r="8" /><path d={mark === 'pass' ? 'M-3.500,.3l2.500,2.500L3.500,-2.500' : 'M-3,-3L3,3M3,-3L-3,3'} />
        </g>
      )}
      {marks && <Marks marks={marks} w={w} />}
      {flash && (
        <g key={flash.id} className={`flash flash-${flash.kind}`}>
          <rect className="ring" width={w} height={h} rx="8" />
          {pill && (
            <g className="pill-mark" transform={`translate(${w - pw + 4},-7)`}>
              <rect width={pw} height="18" rx="9" />
              <g transform="translate(3,3)"><Glyph name={pill} size={12} /></g>
            </g>
          )}
        </g>
      )}
    </g>
  )
}

// The hardening shield, sitting on a tile's top edge.
function Marks({ marks, w }) {
  if (!marks.shield) return null
  return (
    <g className={`micro-svg shield ${marks.shield.level}`} transform={`translate(${w - 14},-5)`}>
      <path transform="scale(.8)" d="M6.5 0 13 2.5V7c0 3.6-2.6 5.8-6.5 7C2.600 12.800 0 10.600 0 7V2.500Z" />
    </g>
  )
}

// An arrowhead part way along each leg, clear of the tiles at either end.
function Ways({ pts }) {
  return pts.slice(1).map((b, i) => {
    const a = pts[i]
    if (pts.length > 5 && i !== pts.length >> 1) return null
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < (pts.length > 5 ? 1 : 30)) return null
    const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
    return <path key={i} className="way" d="M-4,-3L4,0L-4,3z" transform={`translate(${a[0] + (b[0] - a[0]) * 0.3},${a[1] + (b[1] - a[1]) * 0.3}) rotate(${angle})`} />
  })
}

// A worker pool on floor 01: one upright compute tray. One figure, one bar and
// one status line, so an empty pool says so once.
function Tray({ at, w, h, pool, flash, picked, onClick, offPath, short }) {
  const [x, y] = at
  const s = pool.slots
  const used = s.known ? s.used : 0
  const share = pct(used, s.capacity)
  const segments = 24
  const on = used ? Math.max(1, Math.round((share / 100) * segments)) : 0
  const step = (w - 28) / segments
  const compact = h < 100
  const ready = pool.ready >= pool.replicas && pool.ready > 0
  const room = Math.floor((w - 40) / (w < 220 ? 8 : 8.6))
  const full = `${pool.namespace} / ${pool.name}`
  // Party's background nodes differ only at the end, so drop the namespace rather than cut that off.
  const name = short && full.length > room ? pool.name : full
  const status = !s.known ? '' : !ready ? `${pool.ready}/${pool.replicas} ${w < 220 ? 'ready' : 'workers ready'}` : used ? `${num(used)} running` : w < 220 ? 'Idle' : 'Idle, ready for work'
  // The slot squares have a row of their own between the bar and the status
  // line, so a long count in Present type cannot run into them.
  const claimed = []
  for (let i = 0; !compact && i < pool.cells.length && claimed.length < Math.floor((w - 24) / 16); i++) if (pool.cells[i]) claimed.push(pool.cells[i])
  return (
    <g className={`traycard${picked ? ' picked' : ''}${offPath ? ' off-path' : ''}`} transform={`translate(${x - w / 2},${y - h / 2})`} role="button" tabIndex={0} onClick={onClick}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick())}>
      <title>{`${pool.key}: ${s.known ? `${used} of ${s.capacity} slots used` : 'capacity unknown'}, ${pool.ready}/${pool.replicas} workers ready`}</title>
      <ellipse className="contact" cx={w / 2} cy={h + 2} rx={w * 0.47} ry="6" />
      <rect className="face" width={w} height={h} rx="12" />
      <circle className={ready ? 'dot-ok' : 'dot-bad'} cx="17" cy="17" r="4.5" />
      <text className="tray-name" x="29" y="22">{cut(name, room)}</text>
      <text className="tray-figure" x="14" y={compact ? 41 : 48}>{s.known ? `${num(used)} of ${num(s.capacity)}${w < 220 ? ' slots' : ' slots in use'}` : 'capacity unknown'}</text>
      {Array.from({ length: segments }, (_, i) => (
        <rect key={i} className={i < on ? 'cell on' : 'cell'} x={14 + i * step} y={compact ? 48 : 58} width={step - 2} height="8" rx="2" />
      ))}
      <text className="tray-sub" x="14" y={h - 12}>{status}</text>
      {claimed.map((c, i) => <rect key={i} className={`core-tile c${c}`} x={14 + i * 16} y={h - 44} width="12" height="12" rx="3" />)}
      <g transform={`translate(${w - 72},${h - 28})`}>
        <rect className="runtime-chip" width="60" height="19" rx="9.5" />
        <text className="runtime-text" x="30" y="13.5">{pool.runtime || '?'}</text>
      </g>
      {flash && <rect key={flash.id} className="claim-ring" width={w} height={h} rx="12" />}
    </g>
  )
}

// Party Mode's node: all ten sandbox slots, drawn one by one.
function SlotTray({ at, w, h, now, refused, present, big, pool, picked, onClick, onAgent, offPath, found, levels }) {
  const [x, y] = at
  const c = pool.counts
  const cols = 5
  const rows = 10 / cols
  const cw = (w - 14) / cols
  const ch = (h - 48) / rows
  const stat = `Running ${c.running} · Transitional ${c.transitional} · Free ${c.free}`
  return (
    <g className={`traycard${picked ? ' picked' : ''}${offPath ? ' off-path' : ''}`} transform={`translate(${x - w / 2},${y - h / 2})`} data-pool={pool.key} onClick={onClick}>
      <title>{`${pool.key}: ${stat}`}</title>
      <rect className="face" width={w} height={h} rx="12" />
      <circle className="dot-ok" cx="20" cy="22" r="5.5" />
      <text className="tray-name" x="34" y="28" role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onClick()}>{w >= 580 ? `${pool.namespace} / ${pool.name} · gvisor` : pool.name}</text>
      {w >= 760 && <text className="tray-pct" x={w - 16} y="28">{stat}</text>}
      {pool.slotList.map((name, i) => {
        const [cx, cy] = [10 + (i % cols) * cw, 42 + Math.floor(i / cols) * ch]
        const tiny = cw < 76 // a phone's cell holds the agent's dot; its name is in the tooltip
        const parts = name && !tiny ? lines(friendly(name, present), Math.floor((cw - 14) / (big ? 11.4 : 10)), Math.floor((cw - 12) / (big ? 11 : 9.6))) : []
        return (
          <g key={i} className={`slot-group life-${(pool.slotStates?.[i] || 'idle').toLowerCase()}${found && !found.has(name) ? ' unmatched' : ''}${levels ? (levels.has(name) ? ` audit-${levels.get(name)}` : ' unmatched') : ''}${name && name === now ? ` now${refused ? ' refused' : ''}` : ''}`} data-slot={i + 1} data-agent-slot={name || ''} style={name ? inked(name) : undefined} transform={`translate(${cx},${cy})`}
            onClick={name ? (e) => { e.stopPropagation(); onAgent(name) } : undefined}>
            <title>{name ? `${name}, ${pool.slotStates?.[i] || 'Running'}` : 'Free slot'}</title>
            <rect className={`slot-cell${name ? '' : ' free'}`} width={cw - 6} height={ch - 6} rx="10" />
            {name && <circle className="id-mark" data-id-dot={name} style={inked(name)} cx={tiny ? (cw - 6) / 2 : 13} cy={tiny ? (ch - 6) / 2 : 13} r="5" />}
            {!name && !tiny && <text className="slot-free" x={(cw - 6) / 2} y={(ch - 6) / 2 + 6}>free</text>}
            {parts.map((part, n) => <text key={n} className="slot-name" x={(cw - 6) / 2} y={(ch - 6) / 2 + 6 - (parts.length - 1) * 8 + n * 16}>{part}</text>)}
          </g>
        )
      })}
    </g>
  )
}

// The identity services live inside agentgateway, so a path to one ends at its stage.
const HOME = { idp: 'auth', kc: 'auth', provider: 'inject' }

const slabCorners = (L, at, i) => [at({ f: i, u: 0, v: 0 }), at({ f: i, u: L.U, v: 0 }), at({ f: i, u: L.U, v: L.D }), at({ f: i, u: 0, v: L.D })]
const poly = (l) => l.map((p) => p.join(',')).join(' ')
const fix = (n) => Math.round(n * 10) / 10

// A closed outline with its corners rounded, for an SVG path or a CSS clip.
export function roundedOutline(pts, r) {
  const toward = (a, b, d) => { const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; const t = Math.min(d, len / 2) / len; return [fix(a[0] + (b[0] - a[0]) * t), fix(a[1] + (b[1] - a[1]) * t)] }
  return `${pts.map((p, n) => {
    const [before, after] = [pts[(n + pts.length - 1) % pts.length], pts[(n + 1) % pts.length]]
    return `${n ? 'L' : 'M'}${toward(p, before, r).join(' ')}Q${fix(p[0])} ${fix(p[1])} ${toward(p, after, r).join(' ')}`
  }).join('')}Z`
}

// A slab's whole silhouette, thickness included.
const silhouette = (L, at, i) => {
  const [a, b, c, d] = slabCorners(L, at, i)
  return [a, b, [b[0], b[1] + L.thick], [c[0], c[1] + L.thick], [d[0], d[1] + L.thick], d]
}
const CORNER = 14

// One slab. The frosted plane itself is an HTML layer behind this (Planes), since
// SVG has no backdrop blur; here are its rim, its edge and, outside the glass
// design, its fill, shadow and grid.
function Slab({ L, at, i, dimmed }) {
  const corners = slabCorners(L, at, i)
  const [, b, c, d] = corners
  const down = ([x, y], n) => [x, y + n]
  const lines = []
  for (let u = L.grid; u < L.U; u += L.grid) lines.push(`M${at({ f: i, u, v: 0 })}L${at({ f: i, u, v: L.D })}`)
  for (let v = L.grid; v < L.D; v += L.grid) lines.push(`M${at({ f: i, u: 0, v })}L${at({ f: i, u: L.U, v })}`)
  return (
    <g className={`floor-plate floor-${i + 1}${dimmed ? ' dimmed' : ''}`}>
      <polygon className="shadow" points={poly(corners.map((p) => down(p, L.thick + 8)))} />
      <polygon className="edge" points={poly([d, c, down(c, L.thick), down(d, L.thick)])} />
      <polygon className="edge" points={poly([b, c, down(c, L.thick), down(b, L.thick)])} />
      <polygon className="slab-base" points={poly(corners)} />
      <polygon className="slab" points={poly(corners)} />
      <path className="grid" d={lines.join('')} />
      <path className="slab-body" d={roundedOutline(silhouette(L, at, i), CORNER)} />
      <path className="slab-top" d={roundedOutline(corners, CORNER)} />
    </g>
  )
}

// The three floors as frosted planes: one HTML layer each, cut to the slab's
// outline and blurring what is behind it, with a soft shadow that falls on the
// floor below. box is the SVG's viewBox and size the stage in pixels, so the
// planes sit exactly under the slabs the SVG draws.
function Planes({ L, at, box, size, dimmed }) {
  const [w, h] = size
  if (!w || !h) return null
  const k = Math.min(w / box[2], h / box[3])
  const [ox, oy] = [(w - box[2] * k) / 2, (h - box[3] * k) / 2]
  return (
    <div className="planes" aria-hidden="true">
      {[0, 1, 2].map((i) => {
        const pts = silhouette(L, at, i).map(([x, y]) => [(x - box[0]) * k + ox, (y - box[1]) * k + oy])
        const [l, t] = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))]
        const [r, b] = [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]
        const cut = `path('${roundedOutline(pts.map(([x, y]) => [x - l, y - t]), CORNER * k)}')`
        const place = { left: l, top: t, width: r - l, height: b - t }
        return (
          <div key={i} className={`plane-set floor-${i + 1}${dimmed(i) ? ' dimmed' : ''}`} data-plane={i + 1}>
            <div className="plane-shadow" style={{ ...place, top: t + 16 * k }}><i style={{ clipPath: cut }} /></div>
            <div className="plane" style={{ ...place, clipPath: cut }} />
          </div>
        )
      })}
    </div>
  )
}

// The outline of a slab including its thickness, cut out of a very large box.
function hole(L, at, i) {
  const [a, b, c, d] = slabCorners(L, at, i)
  const down = ([x, y]) => [x, y + L.thick]
  return `M-100000,-100000H100000V100000H-100000ZM${a}L${b}L${down(b)}L${down(c)}L${down(d)}L${d}Z`
}

// Wraps a floor's contents in one clip for each slab above it, so nothing on a
// lower floor ever shows on top of a higher one.
function Under({ ids, floor, children }) {
  return ids.slice(floor + 1).reduceRight((inner, id) => <g clipPath={`url(#${id})`}>{inner}</g>, children)
}

const TITLE_LINES = [['Workers'], ['Gateway &', 'Egress'], ['Agents &', 'Destinations']]

// Short lines for a note under a title.
const wrapped = (text, chars) => text.split(' ').reduce((l, w) => {
  if (l.length && `${l.at(-1)} ${w}`.length <= chars) l[l.length - 1] += ` ${w}`
  else l.push(w)
  return l
}, [])

// The floor's title, which doubles as its drag handle. It stands off the left
// edge of its own slab, so no other floor can ever be drawn over it or under it.
// A phone has no room beside the slab: there it sits just behind the back edge,
// and the floors are never close enough for another to reach it.
function Badge({ L, at, i, drag, note, grouped, big }) {
  const back = at({ f: i, u: 0, v: 0 })[1]
  const depth = L.D * L.squash
  const lines = L.narrow ? [FLOORS[i]] : TITLE_LINES[i]
  const row = big ? 27 : 23
  const w = L.narrow ? 232 : 46 + Math.max(...lines.map((l) => l.length)) * (big ? 12.8 : 11.2)
  const h = L.narrow ? 24 : 12 + lines.length * row
  // Right-aligned to the slanting left edge, level with the badge's foot.
  const foot = depth / 2 + h / 2
  const x = L.narrow ? 2 : (1 - foot / depth) * L.inset - w - 6
  const y = L.narrow ? back - 30 : back + depth / 2 - h / 2
  const notes = note ? (L.narrow ? [note] : wrapped(note, 18)) : []
  return (
    <g className={`floor-badge floor-${i + 1}${grouped ? ' grouped' : ''}`} data-badge={i + 1} data-grouped={grouped} transform={`translate(${x},${y})`} {...drag}>
      <rect width={w} height={h} rx="9" />
      <path className="grip" d={`M13 ${h / 2 - 6}h0M13 ${h / 2}h0M13 ${h / 2 + 6}h0M20 ${h / 2 - 6}h0M20 ${h / 2}h0M20 ${h / 2 + 6}h0`} />
      {lines.map((l, n) => <text key={l} className="floor-name" x="33" y={h / 2 + 6.5 + (n - (lines.length - 1) / 2) * row}>{l}</text>)}
      {notes.map((l, n) => <text key={l} className="floor-note" x={L.narrow ? w + 12 : 12} y={L.narrow ? h / 2 + 5 : h + 18 + n * 20}>{l}</text>)}
    </g>
  )
}

// Fresh event ids become short pulses. What is already on screen when the view
// opens, or while quiet, is not replayed as new traffic.
function useBursts(shown, quiet) {
  const seen = useRef(null)
  const list = useRef([])
  if (seen.current === null) seen.current = new Set(shown.map((e) => e.id))
  const fresh = shown.filter((e) => !seen.current.has(e.id))
  if (fresh.length) {
    fresh.forEach((e) => seen.current.add(e.id))
    if (seen.current.size > 3000) seen.current = new Set(shown.map((e) => e.id))
    if (!quiet) list.current = [...list.current, ...fresh].slice(-30)
  }
  return list.current
}

export default function Stack({ view, snap, shown, history, off, quiet, elevation, raise, setRaise, onCollapse,
  selected, onSelect, simulated, onMore, present, path, windowLabel, focus, drill, marksFor, historical, step, trails = [], onBypass, motion, live: liveMode, pulse, now, known = history }) {
  const [solo, setSolo] = useState(null)
  const [controls, setControls] = useState(false)
  const [held, setHeld] = useState(null) // the viewBox, kept still while a floor is dragged
  const [group, setGroup] = useState([]) // floors that drag together
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const narrow = useMedia(NARROW)
  const wrap = useRef(null)
  const [size, setSize] = useState([0, 0]) // the stage in pixels, which the glass planes are cut to
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize([e.contentRect.width, e.contentRect.height]))
    ro.observe(wrap.current)
    return () => ro.disconnect()
  }, [])
  const aspect = Math.round((20 * size[0]) / Math.max(1, size[1])) / 20
  const L = layoutFor(narrow, aspect)
  const big = !narrow && L.U > 1560 // wide floors have room for larger type
  const svg = useRef(null)
  const front = useRef(null)
  const dragging = useRef(null)
  const slots = useRef({ agents: [], dests: [] })
  const fresh = useBursts(shown, quiet)

  useEffect(() => {
    if (!controls) return undefined
    const close = (e) => e.key === 'Escape' && setControls(false)
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [controls])

  // Browsers ignore touch-action on shapes inside an SVG, so a touch on a drag
  // handle is claimed here before it can scroll the page and cancel the drag.
  useEffect(() => {
    const el = front.current
    const claim = (e) => e.target.closest('.floor-badge, .floor-drag') && e.cancelable && e.preventDefault()
    el.addEventListener('touchstart', claim, { passive: false })
    return () => el.removeEventListener('touchstart', claim)
  }, [])

  const { target, floors, lift, go, jump } = elevation
  const spread = floors[2] // how far apart the stack is, 0 to 1

  const byName = view.byName
  const agentName = focus?.name || null
  const sel = agentName && !path ? byName.get(agentName) : null
  const picked = agentName
  const traceId = selected?.type === 'trace' ? selected.id : null
  const runtime = unique(history.filter((e) => e.hop.startsWith('runtime>') && e.hop !== 'runtime>run').map((e) => e.target))
    .filter((n) => !byName.has(n)).slice(-10)
  const routed = view.filtered ? new Set(history.map((e) => e.target)) : null

  // What the path needs a card for, whether or not it is busy.
  const refs = [...(path?.participants || [])]
  const need = (kinds) => refs.filter((r) => kinds.includes(r.split(':')[0])).map((r) => r.slice(r.indexOf(':') + 1))
  const needAgents = unique(need(['agent', 'a2a']))
  const needDests = need(['mcp', 'llm'])
  const dests = unique([...[...snap.mcpServers, ...snap.llmBackends].map((t) => t.name), ...runtime, ...needDests])
    .filter((n) => !routed || routed.has(n) || needDests.includes(n))

  const live = new Set(path ? [...path.active].map((r) => r.slice(r.indexOf(':') + 1)) : shown.flatMap((e) => [e.actor, e.target]))
  const lit = (name) => live.has(name)
  const offPath = (...ids) => (focus && path && !ids.some((id) => path.participants.has(id)) ? ' off-path' : '')
  // A drill-down highlights its components and agents and dims the rest.
  const drilled = (...ids) => (!drill ? '' : ids.some((id) => drill.nodes.includes(id)) ? ' picked' : ' off-path')
  const drilledAgent = (name) => (!drill ? '' : drill.levels ? (drill.levels.has(name) ? ` audit-${drill.levels.get(name)}` : ' off-path') : drill.agents.has(name) ? ' picked' : ' off-path')
  // A gate is red only while the step on screen was refused there. Earlier
  // refusals are counted in its subtitle, not painted on an allowed step.
  const newest = shown.at(-1)
  const refusedNow = (stage) => (historical ? false
    : path ? path.current?.outcome === 'blocked' && path.current.points.at(-1) === stage
      : !!newest && isBlocked(newest) && route(newest).lane === 'gateway' && blockedAt(newest) === stage)
  // The verdict at each check, the same one the Flow view shows.
  const checking = !focus && !drill && !historical && !!step && Object.keys(step.stages).length > 0
  const checkAt = (stage) => (checking ? step.stages[stage] || '' : '')
  const refusalAt = (stage) => (checkAt(stage) === 'stop' ? { policy: step.policy, reason: step.reason } : null)
  const bypassed = (stage) => (checking && !step.stages[stage] ? ' bypassed' : '')
  const refusedAgent = !focus && !drill && step?.outcome === 'blocked' ? step.agent : ''
  const namesAt = (stage, n) => {
    const all = unique(snap.policies.filter((p) => STAGE_CATS[stage].includes(p.category)).map((p) => p.name))
    // The ones the call's record names come first.
    const first = checkAt(stage) ? all.filter((x) => step.policies?.includes(x)) : []
    return unique([...first, ...all]).slice(0, n)
  }
  const callees = new Set(focus ? focus.callees.map((c) => c.name) : drill?.callees || [])
  const active = (...ids) => (path && ids.some((id) => path.active.has(id)) ? ' lit' : '')

  // ---- top floor: agents on the back rows, tools and models on the front row
  const party = !!snap.party
  const recent = new Map()
  history.forEach((e, i) => { recent.set(e.actor, i / history.length); recent.set(e.target, i / history.length) })
  // Party shows all twenty agents at once, so its rows are denser.
  const top3 = party
    ? narrow ? { agents: [40, 74, 108, 142, 176], dests: [222, 256], h: 28, dh: 28, per: 4, dper: 4 } : { agents: [52, 107, 162], dests: [236], h: 44, dh: 44, per: 8, dper: 8 }
    : narrow ? { agents: [46, 90], dests: [180, 228], h: 36, dh: 36, per: 3, dper: 3 } : { agents: [62, 128], dests: [230], h: 52, dh: 50, per: 6, dper: 6 }
  // One span for every row, so tiles stand in columns with clear gaps between.
  const columns = bounds(L, top3.agents[0], top3.h)
  const places = (ys, h, per) => ys.flatMap((y) => row(L, 2, y, h, per, 240, narrow ? undefined : columns, narrow ? undefined : 24))
  const agentSlots = places(top3.agents, top3.h, top3.per)
  const destSlots = places(top3.dests, top3.dh, top3.dper)
  const strangers = !path && shown.some((e) => !byName.has(e.actor) && !dests.includes(e.actor))
  const meshed = new Set(known.flatMap((e) => [e.actor, e.target]))
  const agentScore = (name) => (meshed.has(name) ? 10 : 0) + (drill?.levels?.has(name) ? 300 : 0) + (needAgents.includes(name) ? 200 : 0) + (name === picked ? 100 : 0) + (lit(name) ? 20 : 0) + 5 * (recent.get(name) || 0)
  const destScore = (name) => (meshed.has(name) ? 10 : 0) + (needDests.includes(name) ? 200 : 0) + (lit(name) ? 40 : 0) + (name.startsWith('llm') ? 6 : 0) + 5 * (recent.get(name) || 0)
  // While filtering, every match may take a tile, not just the busiest.
  const candidates = unique([...(view.filtered ? view.agents : view.featured).map((a) => a.name), ...needAgents.filter((n) => byName.has(n)), ...[...(drill?.levels?.keys() || [])].filter((n) => byName.has(n)), ...(picked && byName.has(picked) ? [picked] : [])])
  slots.current.agents = stickySlots(slots.current.agents, candidates, agentScore, Math.min(agentSlots.length - 1, candidates.length))
  slots.current.dests = stickySlots(slots.current.dests, dests, destScore, Math.min(destSlots.length - (strangers ? 2 : 1), dests.length))
  // In Party every story agent and tool keeps a fixed place.
  const agentTiles = party ? view.agents.filter((a) => a.story).map((a) => a.name) : slots.current.agents.filter((n) => n && byName.has(n))
  const destTiles = party ? dests.slice(0, destSlots.length) : slots.current.dests.filter((n) => n && dests.includes(n))
  const agentPos = new Map(agentTiles.map((n, i) => [n, agentSlots[i]]))
  const destPos = new Map(destTiles.map((n, i) => [n, destSlots[i]]))
  const agentMore = !party && view.agents.length > agentTiles.length ? agentSlots[agentTiles.length] : null
  const destMore = !party && dests.length > destTiles.length ? destSlots[destTiles.length] : null
  const callers = destSlots[destSlots.length - 1]
  const posOf = (name) => agentPos.get(name) || destPos.get(name) || (byName.has(name) ? agentMore : null)
    || (dests.includes(name) ? destMore : null) || callers

  // ---- bottom floor: one tray per pool
  const count = Math.max(1, view.pools.length)
  const cols = narrow ? Math.min(count, 2) : Math.min(count, 4)
  const stacked = count > cols
  const trayH = narrow ? (party ? 110 : 90) : party ? 208 : stacked ? 108 : 130
  const trayY = party ? 137 : stacked ? 70 : 134
  const trayRows = Array.from({ length: Math.ceil(count / cols) }, (_, r) => row(L, 0, narrow ? (count > 2 ? 70 + r * 120 : 130) : trayY + r * 118, trayH, cols, party && cols === 1 ? L.U - 170 : 460)).flat()
  // Beside background nodes, the story node is wider so its ten slot names fit.
  if (!narrow && count > 1 && view.pools[0]?.slotList) {
    const [lo, hi] = bounds(L, trayY, trayH)
    const rest = (hi - lo - 620) / (count - 1)
    trayRows.forEach((_, i) => {
      const x = i ? lo + 620 + rest * (i - 0.5) : lo + 310
      trayRows[i] = { ...onFloor(L, 0, x, trayY), w: i ? rest - 10 : 610, h: trayH }
    })
  }
  const trays = view.pools.map((p, i) => ({ p, key: p.key, centre: trayRows[i] }))
  const trayOf = (name) => {
    const a = byName.get(name)
    return a && trays.find((t) => t.key === a.pool)
  }

  // ---- middle floor: agentgateway with its three stages, then egress
  const gates = () => {
    if (narrow) {
      // Auth / JWT has two services to name, so it takes a row of its own.
      const [inj, grd] = row(L, 1, 184, 96, 2, 180)
      return [...row(L, 1, 76, 96, 1, 2 * inj.w + 6), inj, grd, ...row(L, 1, 290, 50, 2, 180)]
    }
    const lo = bounds(L, 40, 0)[0] + 10
    // Widths grow with the floor; the gaps the connectors use do not.
    const k = (L.U - 162 - 114) / 1084
    const card = (x, y, w, h) => ({ ...onFloor(L, 1, x + w / 2, y), w, h })
    const [a, i, g, e] = [316, 284, 262, 222].map((w) => w * k)
    const out = lo + a + i + g + 114
    return [card(lo, 170, a, 166), card(lo + a + 28, 170, i, 166), card(lo + a + i + 56, 170, g, 166), card(out, 124, e, 74), card(out, 216, e, 74)]
  }
  const [auth, inject, guard, allow, block] = gates()
  const identity = !off.has('cred')
  const substrate = !off.has('substrate')

  // Calls on screen that went straight to atenet-egress.
  const skipping = [...(path ? (focus ? path.hops : [path.current]) : []), ...trails].filter((hop) => hop.bypass)

  // ---- floor heights: how close two floors may come depends on what is drawn
  const topOf = (cards) => Math.min(...cards.map((c) => c.v * L.squash - c.h / 2))
  // Room for the rings and pills that sit on a card's top edge.
  const titleTop = narrow ? -30 : Infinity // a phone's title is behind the back edge
  const gaps = minGaps(L, [
    Math.min(titleTop, topOf(trays.map((t) => t.centre)) - 8),
    Math.min(titleTop, topOf([auth, inject, guard, allow, block]) - (narrow ? 8 : 38), !narrow && skipping.length ? 12 : Infinity),
  ])
  const height = (offsets) => ordered(offsets, L, gaps).map((o, i) => i * L.spacing + o)
  const z = height(lift).map((h, i) => h * floors[i])
  const at = projector(L, z)

  // ---- what the slabs above are hiding, while the stack opens or shuts
  const hidden = (card) => !solo && occluded(L, z, card)

  // ---- the trace path
  const box4 = (p) => p && (hidden(p) ? HIDDEN : [...at(p), p.w / 2, p.h / 2])
  const fixed = { auth, inject, guard, allow, block }
  const locate = (ref) => {
    if (HOME[ref]) return box4(fixed[HOME[ref]])
    if (fixed[ref]) return box4(fixed[ref])
    const [kind, name] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)]
    if (kind === 'tray') return box4(trays.find((t) => t.key === name)?.centre)
    if (kind === 'agent' || kind === 'a2a') return box4(agentPos.get(name))
    if (kind === 'mcp' || kind === 'llm') return box4(destPos.get(name))
    return null
  }

  // ---- right-angled connectors, in lanes kept clear of every card
  const back = (f) => at({ f, u: 0, v: 0 })[1]
  const frontOf = (f) => at({ f, u: 0, v: L.D })[1] + L.thick
  const lanes = { gap: 24, into: back(1) + 29, out: back(1) + 12, below: (frontOf(2) + back(1)) / 2 + 2, riser: L.U + 22, tray: back(0) + 11 }
  const firstDest = onFloor(L, 2, 0, top3.dests[0] - 1).v
  const place = (card) => ({ f: card.f, box: [...at(card), card.w / 2, card.h / 2], front: card.f === 2 && card.v >= firstDest, side: card === allow || card === block })
  const cardOf = (ref) => {
    if (fixed[HOME[ref] || ref]) return fixed[HOME[ref] || ref]
    const name = ref.slice(ref.indexOf(':') + 1)
    return ref.startsWith('tray:') ? trays.find((t) => t.key === name)?.centre : agentPos.get(name) || destPos.get(name)
  }
  const router = narrow ? undefined : (a, b, lane = 0) => {
    const [from, to] = [cardOf(a.ref), cardOf(b.ref)]
    // Fainter paths sit a few pixels to either side of the one on screen.
    const o = Math.ceil(lane / 2) * (lane % 2 ? 5 : -5)
    return from && to ? route3d(place(from), place(to), lane ? { ...lanes, gap: lanes.gap + o, into: lanes.into + o, out: lanes.out + o * 0.8, below: lanes.below + o, dx: o * 1.6 } : lanes) : null
  }

  // Where a card is, so a hop number is not set on top of its text.
  const cards = [...trays.map((t) => t.centre), auth, inject, guard, allow, block, ...agentSlots, ...destSlots].map(box4).filter((b) => b !== HIDDEN)
  const covered = ([x, y]) => cards.some(([cx, cy, hw, hh]) => Math.abs(x - cx) < hw + 9 && Math.abs(y - cy) < hh + 9)

  // ---- live beams, only while there is no trace path to draw
  // The unbroken stretches of a route between cards that can be seen.
  const showing = (nodes) => nodes.reduce((runs, n) => {
    if (hidden(n)) runs.push([])
    else runs.at(-1).push(n)
    return runs
  }, [[]]).filter((run) => run.length > 1)
  const join = (run) => {
    if (narrow) { const pts = run.map(at); return { pts, d: `M${pts.join('L')}` } }
    const parts = run.slice(1).map((n, i) => route3d(place(run[i]), place(n), lanes))
    return { pts: parts.at(-1), d: parts.map((p) => rounded(p)).join('') }
  }
  const beams = new Map()
  // The mesh below shows the traffic; a whole rail is drawn only for an inspected trace.
  for (const e of path || !traceId ? [] : shown.filter((x) => x.traceId === traceId)) {
    const blocked = isBlocked(e)
    let nodes; let flow = e.flowType
    // Calls seen only from inside the sandbox have no gateway evidence, so no
    // path is drawn that would appear to skip it.
    if (e.hop.startsWith('runtime>')) continue
    if (e.flowType === 'substrate') {
      const t = trayOf(e.actor)
      if (!t) continue
      nodes = [t.centre, posOf(e.actor)]
    } else if (e.stage === 'identity') {
      nodes = [posOf(e.actor), inject]
    } else if (e.stage === 'substrate') {
      nodes = [callers, posOf(e.target)]
    } else if (e.hop.startsWith('sandbox>egress')) {
      const viaCred = e.flowType === 'cred' && identity
      nodes = [posOf(e.actor), ...(viaCred ? [inject] : []), blocked ? block : allow]
      if (blocked) flow = 'egress_block'
    } else {
      nodes = [posOf(e.actor), auth, ...(blocked ? [] : [posOf(e.target)])]
    }
    for (const run of showing(nodes)) {
      const r = join(run)
      // The cross marks the refusal, so only the leg that ends there carries it.
      const refusedHere = blocked && run.at(-1) === nodes.at(-1)
      beams.set(`${flow}|${refusedHere}|${r.d}`, { ...r, flow, blocked: refusedHere, floors: run.map((n) => n.f), picked: !!traceId && e.traceId === traceId })
    }
  }

  // ---- the mesh: every agent's route through agentgateway, pale and bundled.
  // Agents of a namespace join above the gateway floor, and one trunk leaves for
  // each kind of destination.
  const strands = spread >= 0.85 && !solo ? mesh(known, snap, liveMode ? Date.now() : now).filter((t) => !off.has(t.dest === 'allow' || t.dest === 'block' ? `egress_${t.dest}` : t.dest)) : []
  const rate = rates(strands, liveMode)
  const picking = !!(focus || drill)
  const chosen = !focus && !path && drill ? drill.agents : null
  const spaceName = (name) => byName.get(name)?.namespace || 'other'
  const home = (name) => agentPos.get(name) || agentMore || callers
  const names = [...new Set(strands.map((t) => t.agent))].sort((a, b) => at(home(a))[0] - at(home(b))[0])
  const lane = new Map(names.map((n, i) => [n, (i - (names.length - 1) / 2) * Math.min(3, 24 / Math.max(1, names.length))]))
  const mean = (l) => l.reduce((x, y) => x + y, 0) / l.length
  const nsX = new Map([...new Set(names.map(spaceName))].map((ns) => [ns, mean(names.filter((n) => spaceName(n) === ns).map((n) => at(home(n))[0]))]))
  const gateTop = at(auth)[1] - auth.h / 2
  const joinY = gateTop - 34
  const kindX = (kind) => {
    const xs = destTiles.filter((n) => (snap.llmBackends.some((t) => t.name === n) || n.startsWith('llm')) === (kind === 'llm')).map((n) => at(destPos.get(n))[0])
    return xs.length ? mean(xs) : at(guard)[0]
  }
  const C = (a, b, c) => `C${a} ${b} ${c}`
  const route2 = (t) => {
    const o = lane.get(t.agent)
    const a = home(t.agent)
    const [ax, ay] = at(a)
    const from = [ax, ay + a.h / 2]
    const join = [nsX.get(spaceName(t.agent)) + o, joinY]
    let d = `M${from}${C([from[0], from[1] + 46], [join[0], join[1] - 46], join)}`
    if (t.bypass || t.dest === 'allow' || t.dest === 'block') {
      const n = t.dest === 'block' || (t.bypass && t.blocked) ? block : allow
      const [nx, ny] = at(n)
      const end = [nx - n.w / 2, ny + o]
      return `${d}${C([join[0], join[1] + 40], [end[0] - 70, end[1]], end)}`
    }
    const [x, y] = at(auth)
    const into = [x - auth.w * 0.25 + o, gateTop]
    d += C([join[0], join[1] + 22], [into[0], into[1] - 22], into)
    const gate = t.stop === 'auth' ? auth : t.stop === 'guard' ? guard : t.deep === 0 ? auth : t.deep === 1 ? inject : guard
    if (t.stop) return gate === auth ? `${d}L${[into[0], y + o]}` : `${d}L${[into[0], y + o]}H${at(gate)[0]}`
    const out = [at(gate)[0] + gate.w * 0.25 + o, gateTop]
    const tx = kindX(t.dest) + o
    const trunk = [tx, lanes.below]
    d += `L${[into[0], y + o]}H${out[0]}V${out[1]}${C([out[0], (out[1] + trunk[1]) / 2], [trunk[0], (out[1] + trunk[1]) / 2], trunk)}`
    const tile = [...t.targets].map((n) => destPos.get(n)).find(Boolean) || destMore || callers
    const [dx, dy] = at(tile)
    const to = [dx + o, dy + tile.h / 2]
    return `${d}${C([trunk[0], trunk[1] - 40], [to[0], to[1] + 40], to)}`
  }
  const meshLines = narrow ? [] : strands.map((t) => ({ ...t, d: route2(t), hi: !!chosen?.has(t.agent) && (!drill.server || t.targets.has(drill.server)) }))
  const volume = (match) => meshLines.filter(match).reduce((n, t) => n + t.n, 0)
  const most = Math.max(1, ...meshLines.map((t) => t.n))
  const bandWidth = (n) => 4 + 10 * Math.sqrt(Math.min(1, n / (most * 3)))
  const bands = meshLines.length ? [...nsX].map(([ns, x]) => ({ key: `ns:${ns}`, width: bandWidth(volume((t) => !t.bypass && spaceName(t.agent) === ns)),
    d: `M${[x, joinY]}${C([x, joinY + 22], [at(auth)[0] - auth.w * 0.25, gateTop - 22], [at(auth)[0] - auth.w * 0.25, gateTop])}` })) : []

  const selTray = sel && trayOf(sel.name)
  // A beam from the agent's worker tray up through every floor to its tile.
  const spine = sel ? showing([...(substrate && selTray ? [selTray.centre] : []), auth, posOf(sel.name)])
    .map((run) => ({ ...join(run), floors: run.map((n) => n.f) })) : []

  const dim = sel ? 0.4 : 1
  const piercing = Math.max(0, Math.min(1, (spread - 0.15) / 0.7))
  const moving = floors.some((f) => Math.abs(f - target) > 0.002)
  // Only the newest routes are drawn, so a busy window never becomes a mesh of lines.
  const cap = narrow ? 8 : 14
  const entries = [...beams.entries()]
  const rails = [...entries.filter(([, b]) => !b.picked).slice(-cap), ...entries.filter(([, b]) => b.picked)]
  // The newest event on each tile or tray.
  const flashes = new Map()
  for (const e of solo || piercing < 1 || path ? [] : fresh) {
    if (!visible(e, off)) continue
    const mark = (key, kind) => flashes.set(key, { kind, id: `${e.id}:${kind}` })
    if (e.hop.startsWith('sandbox>egress')) mark(isBlocked(e) ? 'block' : 'allow', isBlocked(e) ? 'block' : 'allow')
    else if (isBlocked(e)) mark('gw', 'block')
    else if (e.hop.startsWith('agent>') && e.flowType !== 'substrate') mark('gw', 'allow')
    if (identity && (e.issuer || e.flowType === 'cred')) {
      if (e.flowType === 'cred') mark('cred', 'key')
      else mark(e.issuerType === 'signin' ? 'kc' : 'idp', 'identity')
    }
    const t = e.flowType === 'substrate' && substrate && trayOf(e.actor)
    if (t) mark(`tray:${t.key}`, 'claim')
  }

  const tally = (f) => history.filter(f).length
  const egress = (blocked) => tally((e) => e.hop.startsWith('sandbox>egress') && isBlocked(e) === blocked)
  const calls = history.filter((e) => route(e).lane === 'gateway')
  const refusal = (e) => (/rate.?limit/i.test(e.detail) ? 'rate' : /budget/i.test(e.detail) ? 'budget' : /guard/i.test(e.detail) ? 'prompt' : 'auth')
  const refused = (kind) => calls.filter((e) => isBlocked(e) && refusal(e) === kind).length
  const authorised = calls.filter((e) => !isBlocked(e)).length
  const pod = (prefix) => {
    const list = snap.pods.filter((p) => p.name.startsWith(prefix))
    return simulated ? 'simulated' : list.length ? `${list.filter((p) => p.state === 'Ready').length}/${list.length} pods ready` : 'no pod found'
  }
  const policies = (...categories) => snap.policies.filter((p) => categories.includes(p.category)).length
  const some = (n, words) => (n ? `${num(n)} ${words}` : '')
  const limits = [some(refused('rate'), 'rate limit'), some(refused('budget'), 'budget'), some(refused('prompt'), 'prompt guard')].filter(Boolean).join(', ')
  const records = tally((e) => e.flowType === 'cred')
  const issued = (id) => tally((e) => e.issuer && (e.issuerType === 'signin') === (id === 'kc'))

  // Sized for the default spread at least, so collapsing does not zoom the stage.
  const full = height(raise)
  const top = Math.max(...full, 2 * L.spacing)
  const bottom = Math.min(...full, 0)
  const box = held || [-L.title - 4, -top - (narrow ? 40 : 18), L.title + L.U + 14, top - bottom + L.D * L.squash + (narrow ? 66 : 38)]

  // ---- moving floors: one, a selected group, or all of them
  const offsets = ordered(raise, L, gaps)
  const tightest = Math.min(...gaps)
  // One shared movement, stopped before any moved floor meets one that stays.
  const shifted = (floorsMoved, from, delta) => {
    const hs = from.map((o, i) => i * L.spacing + o)
    let lo = -Infinity; let hi = Infinity
    for (const i of floorsMoved) {
      lo = Math.max(lo, RAISE[0] - from[i])
      hi = Math.min(hi, RAISE[1] - from[i])
      if (i > 0 && !floorsMoved.includes(i - 1)) lo = Math.max(lo, gaps[i - 1] - (hs[i] - hs[i - 1]))
      if (i < 2 && !floorsMoved.includes(i + 1)) hi = Math.min(hi, hs[i + 1] - hs[i] - gaps[i])
    }
    const d = Math.min(Math.max(delta, Math.min(0, lo)), Math.max(0, hi))
    return from.map((o, i) => Math.round(floorsMoved.includes(i) ? o + d : o))
  }
  const movedBy = (i) => (group.includes(i) ? group : [i])
  const toggleGroup = (i) => setGroup((g) => (g.includes(i) ? g.filter((x) => x !== i) : [...g, i]))
  const release = () => { dragging.current = null; setHeld(null) }
  const nudge = (next) => { jump(next); setRaise(next) }
  const handle = (i) => ({
    tabIndex: 0, role: 'slider', 'aria-label': `Height of floor ${i + 1}, ${FLOORS[i]}. Drag, or use the up and down arrows. Shift-click to drag floors together.`,
    'aria-valuemin': RAISE[0], 'aria-valuemax': RAISE[1], 'aria-valuenow': Math.round(offsets[i]), 'aria-orientation': 'vertical',
    onPointerDown: (e) => {
      e.preventDefault()
      window.getSelection()?.removeAllRanges()
      if (e.shiftKey) { toggleGroup(i); return }
      if (spread < 0.5 || e.button > 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      const r = front.current.getBoundingClientRect()
      dragging.current = { i, y: e.clientY, from: offsets, k: Math.min(r.width / roomy[2], r.height / roomy[3]) }
      setHeld(box)
    },
    onPointerMove: (e) => {
      const d = dragging.current
      if (d && d.i === i) nudge(shifted(movedBy(i), d.from, -(e.clientY - d.y) / d.k))
    },
    onPointerUp: release,
    onPointerCancel: release,
    onKeyDown: (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      e.preventDefault()
      nudge(shifted(movedBy(i), offsets, e.key === 'ArrowUp' ? 10 : -10))
    },
  })

  // The average gap between floors, which the spread controls set for all three.
  const gap = Math.round(L.spacing + (offsets[2] - offsets[0]) / 2)
  const spreadAll = (g) => {
    setRaise([0, 1, 2].map((i) => Math.round(i * (g - L.spacing))))
    if (target < 1) go(1)
  }

  // Part way through the explode the lower floors fade in. Once apart they are
  // never faded: the gaps above keep every card clear of the slab over it.
  const explodeFade = (i) => (i === 2 ? 1 : clamp01((spread - 0.3) / 0.6))
  const shownAt = (i) => {
    const opacity = solo && (i === 2 || solo !== i + 1) ? 1 : explodeFade(i)
    // An inline opacity beats the stylesheet, so none is set on a fully shown floor.
    if (opacity >= 1) return undefined
    return { opacity, ...(opacity < 0.02 ? { visibility: 'hidden' } : {}) }
  }
  const clips = solo ? [] : [0, 1, 2].map((i) => `${uid}-clip${i}`)
  const faded = (i) => (solo && solo !== i + 1 ? ' dimmed' : '')
  const pickAgent = (name) => onSelect(agentName === name ? null : { type: 'agent', id: name })
  const node = (id) => () => onSelect({ type: 'node', id })
  const heading = (f, x, y, text) => {
    const [px, py] = at(onFloor(L, f, x, y))
    return <text className="row-label" x={px} y={py}>{text}</text>
  }
  // Room beyond the slabs, so a card, mark or label at the right edge is whole.
  const roomy = [box[0] - 6, box[1] - 8, box[2] + 44, box[3] + 16]

  return (
    <main className="stackview">
      <div className="stack-tools">
        <button aria-expanded={controls} className={controls || solo ? 'on' : ''} onClick={() => setControls(!controls)}>
          Floor controls{solo ? ` · ${FLOORS[solo - 1]}` : ''}
        </button>
      </div>
      {controls && (
        <div className="floor-controls" role="dialog" aria-label="Floor controls">
          <div className="pillbar" role="group" aria-label="Floor filter">
            <button className={solo ? '' : 'on'} onClick={() => setSolo(null)}>All floors</button>
            {[3, 2, 1].map((n) => (
              <button key={n} className={solo === n ? 'on' : ''} onClick={() => setSolo(solo === n ? null : n)}>{FLOORS[n - 1]}</button>
            ))}
          </div>
          <div className="elevation">
            <label>
              <span>Flat</span>
              <input type="range" min="0" max="100" value={Math.round(target * 100)} aria-label="Floor elevation"
                onChange={(e) => go(Number(e.target.value) / 100)}
                onPointerUp={(e) => Number(e.currentTarget.value) === 0 && onCollapse()}
                onKeyUp={(e) => Number(e.currentTarget.value) === 0 && onCollapse()} />
              <span>Exploded {Math.round(target * 100)}%</span>
            </label>
            <label className="spread">
              <span>Collapse</span>
              <input type="range" min={tightest} max={L.maxGap} value={Math.max(tightest, Math.min(L.maxGap, gap))} aria-label="Collapse or spread all floors"
                onChange={(e) => spreadAll(Number(e.target.value))} />
              <span>Spread all</span>
            </label>
            <button onClick={() => spreadAll(tightest)}>Collapse</button>
            <button onClick={() => spreadAll(L.maxGap)}>Expand</button>
            <button onClick={() => { setRaise([0, 0, 0]); setGroup([]); go(1) }}>Reset heights</button>
            <div className="pillbar" role="group" aria-label="Drag floors together">
              <span>Drag together</span>
              {[2, 1, 0].map((i) => <button key={i} className={group.includes(i) ? 'on' : ''} aria-pressed={group.includes(i)} onClick={() => toggleGroup(i)}>{FLOORS[i]}</button>)}
              <button onClick={() => setGroup([0, 1, 2])}>All</button>
              <button onClick={() => setGroup([])}>None</button>
            </div>
            {[2, 1, 0].map((i) => (
              <label key={i} className="raise">
                <span>{FLOORS[i]} height</span>
                <input type="range" min={RAISE[0]} max={RAISE[1]} value={Math.round(offsets[i])} aria-label={`Raise floor ${i + 1}, ${FLOORS[i]}`}
                  onChange={(e) => setRaise(shifted([i], offsets, Number(e.target.value) - offsets[i]))} />
              </label>
            ))}
            <button onClick={() => setControls(false)}>Close</button>
          </div>
        </div>
      )}
      <div className="stage-wrap" ref={wrap}>
        <Planes L={L} at={at} box={roomy} size={size} dimmed={(i) => !!faded(i)} />
        <svg ref={svg} className={`stack back${narrow ? ' narrow' : ''}${quiet ? ' quiet' : ''}`} viewBox={roomy.join(' ')} aria-hidden="true">
          {[0, 1, 2].map((i) => <Slab key={i} L={L} at={at} i={i} dimmed={!!faded(i)} />)}
          <g className={`mesh${picking ? ' muted-mesh' : path ? ' behind' : ''}`}>
            {bands.map((b) => <path key={b.key} data-trunk={b.key} className="trunk" d={b.d} style={{ strokeWidth: b.width }} />)}
            {meshLines.map((t) => (
              <g key={t.key} data-strand={t.agent} data-dest={t.dest} className={`strand${t.bypass ? ' bypass' : ''}${t.hi ? ' hi' : ''}`} style={inked(t.agent)}>
                <path className="line" d={t.d} data-mv={`${t.hi ? 'hi' : picking ? 'lo' : ''}:${t.key}`} data-rate={t.hi ? Math.max(0.5, rate.get(t.key)) : rate.get(t.key)} data-state={t.hi ? 'hi' : picking ? 'lo' : ''}
                  data-who={t.agent} data-targets={[...t.targets].join('|')} data-deny={t.blocked ? '1' : undefined} data-reply={!t.blocked && ['mcp', 'llm', 'a2a'].includes(t.dest) ? '1' : undefined} />
              </g>
            ))}
          </g>
          <g className="rails" style={{ opacity: solo ? 0.12 : piercing }}>
            {rails.map(([k, b]) => (
              <g key={k} className={`rail flow-${b.flow}${b.picked ? ' selected' : ''}`} data-floors={b.floors.join(',')} style={{ opacity: b.picked ? 1 : dim }}>
                <path className="line" d={b.d} />
                <Ways pts={b.pts} />
                {b.blocked && <path className="cross" d={`M${b.pts.at(-1)[0] - 5},${b.pts.at(-1)[1] - 5} l10,10 m0,-10 l-10,10`} />}
              </g>
            ))}
            {spine.map((s) => <g key={`${sel.name}:${s.d}`} className="rail spine-beam" data-floors={s.floors.join(',')}><path className="soft" d={s.d} /><path className="line" d={s.d} /></g>)}
          </g>
        </svg>
        <Motion root={wrap} on={motion} slow={present} events={pulse.events} beat={pulse.beat} />
        <svg ref={front} className={`stack front${narrow ? ' narrow' : ''}${big ? ' big' : ''}${moving ? ' moving' : ''}`} viewBox={roomy.join(' ')}
          role="group" aria-label="Three stacked floors of agent traffic">
          <defs>
            {clips.map((id, i) => <clipPath key={id} id={id}><path d={hole(L, at, i)} clipRule="evenodd" /></clipPath>)}
          </defs>
          {/* Any empty part of a slab drags its floor. Cards sit above these. */}
          {spread > 0.5 && [0, 1, 2].map((i) => (
            <polygon key={i} className="floor-drag" data-floor={i + 1} points={poly(slabCorners(L, at, i))} {...handle(i)} tabIndex={-1} />
          ))}
          {piercing === 1 && !solo && <TracePath path={path} locate={locate} part="lines" obstacles={cards} historical={historical} router={router} only={!focus} />}
          <Under ids={clips} floor={0}>
          <g className={`floor-items floor-1${faded(0)}${substrate ? '' : ' flow-off'}`} style={shownAt(0)}>
            {trays.map((t) => (t.p.slotList ? (
              <SlotTray key={t.key} present={present} big={big} refused={!!refusedAgent} now={focus ? focus.name : step?.agent} at={at(t.centre)} w={t.centre.w} h={t.centre.h} pool={t.p} onAgent={pickAgent} found={view.filtered ? byName : null} levels={drill?.levels}
                picked={selTray?.key === t.key || (selected?.type === 'pool' && selected.id === t.key)} offPath={!!offPath(`tray:${t.key}`)}
                onClick={() => onSelect({ type: 'pool', id: t.key })} />
            ) : (
              <Tray key={t.key} short={party} at={at(t.centre)} w={t.centre.w} h={t.centre.h} pool={t.p} flash={flashes.get(`tray:${t.key}`)}
                picked={selTray?.key === t.key || (selected?.type === 'pool' && selected.id === t.key)} offPath={!!offPath(`tray:${t.key}`)}
                onClick={() => onSelect({ type: 'pool', id: t.key })} />
            )))}
          </g>
          </Under>
          <Under ids={clips} floor={1}>
          <g className={`floor-items floor-2${faded(1)}`} style={shownAt(1)}>
            {!narrow && <rect className="gateway-shell" x={at(auth)[0] - auth.w / 2 - 14} y={at(auth)[1] - auth.h / 2 - 38} width={at(guard)[0] + guard.w / 2 - at(auth)[0] + auth.w / 2 + 28} height={auth.h + 52} rx="16" />}
            {!narrow && <text className="row-label gateway-name" x={at(auth)[0] - auth.w / 2 + 2} y={at(auth)[1] - auth.h / 2 - 11}>agentgateway</text>}
            {!narrow && <text className="row-label egress-name" x={at(allow)[0] - allow.w / 2 + 2} y={at(allow)[1] - allow.h / 2 - 12}>atenet-egress</text>}
            <Tile id="auth" mark={checkAt('auth')} rows={namesAt('auth', 2)} refusal={refusalAt('auth')} at={at(auth)} w={auth.w} h={auth.h} big={big} small={narrow} flash={flashes.get('gw')} onClick={node('auth')} title="Auth / JWT"
              tip={`agentgateway: ${policies('JWT', 'API key', 'Authorisation', 'Tool authorisation')} authentication and authorisation policies`}
              cls={`gate${bypassed('auth')}${drilled('auth')}${offPath('auth', 'idp', 'kc')}${active('auth', 'idp', 'kc')}${refusedNow('auth') ? ' block' : ''}`}
              sub={[some(authorised, 'authorised'), some(refused('auth'), 'refused')].filter(Boolean).join(' · ')}
              chips={['idp', 'kc'].map((id) => ({ id, name: id === 'kc' ? 'sign-in-issuer' : 'workload-issuer', cls: `${drilled(id)}${active(id)}${identity ? '' : ' flow-off'}`, onClick: node(id),
                tip: `${id === 'kc' ? `Sign-in tokens. ${pod('sign-in-issuer')}` : `Workload identity. ${pod('workload-issuer')}`}. ${num(issued(id))} verified, ${windowLabel}` }))} />
            <Tile id="inject" mark={checkAt('inject')} rows={namesAt('inject', 2)} refusal={refusalAt('inject')} at={at(inject)} w={inject.w} h={inject.h} big={big} small={narrow} flash={flashes.get('cred')} onClick={node('inject')} title={narrow ? 'Injection' : 'Credential injection'}
              cls={`gate${bypassed('inject')}${drilled('inject')}${offPath('inject', 'provider')}${active('inject', 'provider')}`} sub={some(records, records === 1 ? 'record' : 'records')}
              chips={[{ id: 'provider', name: 'k8s-credential-provider', cls: `${drilled('provider')}${active('provider')}${identity ? '' : ' flow-off'}`, onClick: node('provider'), tip: 'Credential exchange. Metadata only, never a secret.' }]} />
            <Tile id="guard" chips={[]} mark={checkAt('guard')} rows={namesAt('guard', 4)} refusal={refusalAt('guard')} at={at(guard)} w={guard.w} h={guard.h} big={big} small={narrow} onClick={node('guard')} title="Guard & limits"
              tip={`agentgateway: ${policies('Prompt guard', 'Rate limit', 'Budget')} prompt guard, rate limit and budget policies${limits ? `. Refused: ${limits}` : ''}`}
              cls={`gate${bypassed('guard')}${drilled('guard')}${offPath('guard')}${active('guard')}${refusedNow('guard') ? ' block' : ''}`} sub={some(refused('rate') + refused('budget') + refused('prompt'), 'refused')} />
            <Tile id="allow" at={at(allow)} w={allow.w} h={allow.h} big={big} flash={flashes.get('allow')} onClick={node('allow')} title="Egress allowed"
              cls={`allow${drilled('allow')}${off.has('egress_allow') ? ' flow-off' : ''}${offPath('allow')}${active('allow')}`} sub={some(egress(false), 'allowed')} />
            <Tile id="block" mark={refusedNow('block') ? 'stop' : ''} at={at(block)} w={block.w} h={block.h} big={big} flash={flashes.get('block')} onClick={node('block')} title="Egress blocked"
              cls={`${egress(true) ? 'egress-block' : ''}${refusedNow('block') ? ' block' : ''}${drilled('block')}${off.has('egress_block') ? ' flow-off' : ''}${offPath('block')}${active('block')}`} sub={some(egress(true), 'blocked')} />
          </g>
          </Under>
          <g className={`floor-items floor-3${faded(2)}`}>
            {heading(2, columns[0] + (narrow ? 4 : 13), top3.agents[0] - top3.h / 2 - (narrow ? 8 : 9), 'Agents')}
            {heading(2, columns[0] + (narrow ? 4 : 13), top3.dests[0] - top3.dh / 2 - (narrow ? 8 : 9), 'Destinations')}
            {agentTiles.map((name) => {
              const a = byName.get(name)
              const p = agentPos.get(name)
              return (
                <Tile key={name} who={name} at={at(p)} w={p.w} h={p.h} big={big} small={narrow} title={party && narrow ? name.split('-')[0] : present ? friendly(name, true).replace(/ Agent$/, '') : name.replace(/^(bot|showcase)-/, '')}
                  tip={`${a.namespace}/${name}, ${a.state === 'Removed' ? 'no longer deployed' : lifeOf(a.state)}${callees.has(name) ? ', A2A callee' : ''}`} progress={a.progress}
                  cls={`agent life-${lifeOf(a.state).toLowerCase()}${picked === name ? ' picked' : ''}${callees.has(name) ? ' a2a-callee' : ''}${drilledAgent(name)}${lit(name) ? ' lit' : ''}${refusedAgent === name ? ' refused' : ''}${offPath(`agent:${name}`, `a2a:${name}`)}`}
                  marks={narrow ? undefined : { shield: marksFor?.(name)?.shield }} onClick={() => pickAgent(name)} />
              )
            })}
            {agentMore && <Tile at={at(agentMore)} w={agentMore.w} h={agentMore.h} big={big} cls={`more${focus ? ' off-path' : ''}`} title={`+${num(view.agents.length - agentTiles.length)} agents`}
              tip="Open the Agents tab" onClick={onMore} />}
            {destTiles.map((n) => {
              const kind = n.startsWith('llm') || snap.llmBackends.some((t) => t.name === n) ? 'llm' : 'mcp'
              const p = destPos.get(n)
              return (
                <Tile key={n} at={at(p)} w={p.w} h={p.h} big={big} small={narrow} title={party && narrow ? n.split('-')[0] : present ? friendly(n, true) : n.replace(/^mcp-/, '')} tip={n}
                  cls={`dest ${kind}${lit(n) ? ' lit' : ''}${off.has(kind) ? ' flow-off' : ''}${drill?.server ? (drill.server === n ? ' picked' : ' off-path') : drilled(kind)}${offPath(`${kind}:${n}`)}`}
                  onClick={() => onSelect({ type: 'node', id: kind, name: n })} />
              )
            })}
            {destMore && <Tile at={at(destMore)} w={destMore.w} h={destMore.h} big={big} cls={`dest more${focus ? ' off-path' : ''}`} title={`+${dests.length - destTiles.length} tools`}
              tip={dests.filter((n) => !destTiles.includes(n)).join(', ')} />}
            {strangers && <Tile at={at(callers)} w={callers.w} h={callers.h} big={big} title="Other callers" cls="dest" tip="People, API clients, the controller and sandboxes with no known agent" />}
          </g>
          {skipping.length > 0 && !narrow && piercing === 1 && !solo && (
            <g className={`bypass-pill${skipping.every((x) => x.outcome === 'blocked') ? ' blocked' : ''}`} data-bypass-tag role="button" tabIndex={0} onClick={onBypass} onKeyDown={(e) => e.key === 'Enter' && onBypass()}
              transform={`translate(${at(guard)[0] + guard.w / 2 - 130},${lanes.into})`}>
              <rect x="-168" y="-17" width="336" height="34" rx="17" /><text y="6">{`Bypassed agentgateway · ${skipping.every((x) => x.outcome === 'blocked') ? 'blocked' : 'let through'}`}</text>
            </g>
          )}
          {/* Hop numbers mean something only for one agent's path. */}
          {focus && piercing === 1 && !solo && <TracePath path={path} locate={locate} part="badges" covered={covered} obstacles={cards} historical={historical} router={router} />}
          {[0, 1, 2].map((i) => <g key={i} className={`floor-items${faded(i)}`} style={shownAt(i)}><Badge L={L} big={big} at={at} i={i} drag={handle(i)} grouped={group.includes(i)} note={path?.missing[i] && !simulated && gap > L.spacing / 2 ? path.missing[i] : ''} /></g>)}
        </svg>
      </div>
    </main>
  )
}
