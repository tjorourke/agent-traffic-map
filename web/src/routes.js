// Right-angled connectors for the exploded view. Tiles stand in shared columns,
// so the gap beside a column runs clear to the front of the slab: a line leaves a
// tile sideways, drops down that gap, and turns once above agentgateway. Nothing
// is drawn across a card.

// ends: { f: floor, box: [x, y, halfWidth, halfHeight], front, side }
//   front: on the front row, so it can be left from below
//   side:  entered from its left edge (the egress cards)
// lanes: { gap, into, out, below, riser, tray, dx }, in screen units
//   dx: how far this agent's line sits from the middle of a shared bundle
export function route3d(a, b, lanes) {
  const near = (p, x) => p.box[0] + (x >= p.box[0] ? 1 : -1) * (p.box[2] + lanes.gap / 2)
  // From a tile on the top floor to just past the front of its slab.
  const down = (p, x) => {
    const [px, py, hw, hh] = p.box
    if (p.front) return [[px, py + hh]]
    const gx = near(p, x)
    return [[px + Math.sign(gx - px) * hw, py], [gx, py]]
  }
  const top = (p, dx) => [p.box[0] + p.box[2] * dx, p.box[1] - p.box[3]]
  // Into a component on the gateway floor.
  const land = (p, from) => {
    const [px, py, hw] = p.box
    if (p.side) { const x = px - hw - 22; return [[from, lanes.into], [x, lanes.into], [x, py], [px - hw, py]] }
    const [x, y] = top(p, 0.3 + (lanes.dx || 0) / p.box[2])
    return [[from, lanes.into], [x, lanes.into], [x, y]]
  }
  if (a.f === 2 && b.f === 1) {
    const d = down(a, b.box[0])
    return [...d, ...land(b, d.at(-1)[0])]
  }
  if (a.f === 1 && b.f === 2) {
    const [x, y] = top(a, 0.56 + (lanes.dx || 0) / a.box[2])
    const u = down(b, x)
    return [[x, y], [x, lanes.out], [u.at(-1)[0], lanes.out], ...u.reverse()]
  }
  if (a.f === 1 && b.f === 1) {
    const s = Math.sign(b.box[0] - a.box[0]) || 1
    return [[a.box[0] + s * a.box[2], a.box[1]], [b.box[0] - s * b.box[2], a.box[1]]]
  }
  if (a.f === 2 && b.f === 2) {
    const [d, u] = [down(a, b.box[0]), down(b, a.box[0])]
    return [...d, [d.at(-1)[0], lanes.below], [u.at(-1)[0], lanes.below], ...u.reverse()]
  }
  // Between a worker and an agent: up the outside of the building.
  if (a.f === 0 && b.f === 2) {
    const [x, y] = top(a, 0.86)
    const u = down(b, lanes.riser)
    return [[x, y], [x, lanes.tray], [lanes.riser, lanes.tray], [lanes.riser, lanes.below], [u.at(-1)[0], lanes.below], ...u.reverse()]
  }
  if (a.f === 2 && b.f === 0) return route3d(b, a, lanes).reverse()
  return [a.box.slice(0, 2), b.box.slice(0, 2)]
}

// The same line with its corners rounded.
export function rounded(pts, r = 12) {
  const p = pts.filter((x, i) => !i || Math.hypot(x[0] - pts[i - 1][0], x[1] - pts[i - 1][1]) > 0.5)
  let d = `M${p[0]}`
  for (let i = 1; i < p.length - 1; i++) {
    const [a, b, c] = [p[i - 1], p[i], p[i + 1]]
    const toward = (q) => {
      const n = Math.hypot(q[0] - b[0], q[1] - b[1])
      const k = Math.min(r, n / 2) / n
      return [b[0] + (q[0] - b[0]) * k, b[1] + (q[1] - b[1]) * k]
    }
    d += `L${toward(a)}Q${b} ${toward(c)}`
  }
  return `${d}L${p.at(-1)}`
}

// n + 1 points spread evenly along a line, for placing marks on it.
export function spaced(pts, n) {
  const lengths = pts.slice(1).map((b, i) => Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]))
  const total = lengths.reduce((x, y) => x + y, 0) || 1
  return Array.from({ length: n + 1 }, (_, k) => {
    let want = (total * k) / n
    let i = 0
    while (i < lengths.length - 1 && want > lengths[i]) want -= lengths[i++]
    const t = lengths[i] ? Math.min(1, want / lengths[i]) : 0
    return [0, 1].map((j) => pts[i][j] + (pts[i + 1][j] - pts[i][j]) * t)
  })
}
