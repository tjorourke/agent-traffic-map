// Projection and layout for the stacked floors. A slab is seen from the front, so
// it is a trapezoid: its back edge is shorter by `inset` on each side. Cards are
// placed from their screen position inside the slab's safe area.
export const FLOORS = ['Workers', 'Gateway & Egress', 'Agents & Destinations']

const WIDE = { narrow: false, U: 1360, D: 640, inset: 62, squash: 0.42, spacing: 333, thick: 12, grid: 68, title: 200, pad: 16, maxGap: 420 }
const NARROW = { narrow: true, U: 372, D: 660, inset: 14, squash: 0.54, spacing: 405, thick: 8, grid: 40, title: 0, pad: 6, maxGap: 430 }

// A stage much wider than it is tall gets wider floors, so the building fills it.
const TALL = 2 * WIDE.spacing + WIDE.D * WIDE.squash + 78
export const layoutFor = (narrow, aspect = 0) => (narrow ? NARROW : { ...WIDE, U: Math.round(Math.max(WIDE.U, Math.min(1840, aspect * TALL - 90 - WIDE.title))) })

const lean = (L, v) => ((L.D - v) / L.D) * L.inset
const toX = (L, u, v) => lean(L, v) + (u * (L.U - 2 * lean(L, v))) / L.U
const toU = (L, x, v) => ((x - lean(L, v)) * L.U) / (L.U - 2 * lean(L, v))

export const projector = (L, z) => (p) => [toX(L, p.u, p.v), p.v * L.squash - z[p.f]]

// The closest each floor may come to the one below it. tops[i] is how far below
// floor i's back edge its highest card or label starts, so the slab above, edge
// included, stops short of it: floors overlap only over bare slab.
export const minGaps = (L, tops) => tops.map((top) => Math.ceil(L.D * L.squash + L.thick + 6 - top))

// Height offsets with the floors kept in order, no closer than their gaps.
export function ordered(raise, L, gaps) {
  let below = -Infinity
  return raise.map((r, i) => {
    below = Math.max(i * L.spacing + r, below + (gaps[i - 1] || 0))
    return below - i * L.spacing
  })
}

// The left and right limits for a card of height h centred at depth y, in
// screen units on the slab.
export function bounds(L, y, h) {
  const side = lean(L, (y - h / 2) / L.squash) + L.pad
  return [side, L.U - side]
}

// A floor position from screen coordinates relative to that floor.
export const onFloor = (L, f, x, y) => ({ f, u: toU(L, x, y / L.squash), v: y / L.squash })

// n evenly spread cards in one row, each no wider than its slot. Rows given the
// same span line up in columns.
export function row(L, f, y, h, n, width, span = bounds(L, y, h), space = L.narrow ? 6 : 10) {
  const [lo, hi] = span
  const slot = (hi - lo) / Math.max(1, n)
  const w = Math.min(width, slot - space)
  return Array.from({ length: n }, (_, i) => ({ ...onFloor(L, f, lo + slot * (i + 0.5), y), w, h }))
}

// Keeps tiles in their slots between ticks: a newcomer only takes the slot of a
// member that has dropped out.
export function stickySlots(prev, ids, score, max) {
  const wanted = new Set([...ids]
    .sort((a, b) => score(b) + (prev.includes(b) ? 15 : 0) - score(a) - (prev.includes(a) ? 15 : 0))
    .slice(0, max))
  const slots = prev.slice(0, max).map((id) => (wanted.has(id) ? id : null))
  const fresh = [...wanted].filter((id) => !slots.includes(id))
  for (let i = 0; i < max && fresh.length; i++) if (!slots[i]) slots[i] = fresh.shift()
  return slots
}

// Whether a card is under a higher slab: any of a 3 by 3 spread of its points
// falls inside that slab's outline, thickness included.
export function occluded(L, z, card) {
  const [x, y] = projector(L, z)(card)
  const marks = [-0.45, 0, 0.45]
  return z.some((height, f) => f > card.f && marks.some((i) => marks.some((j) => {
    const down = y + j * card.h + height
    if (down < 0 || down > L.D * L.squash + L.thick) return false
    const u = toU(L, x + i * card.w, Math.min(L.D, down / L.squash))
    return u >= 0 && u <= L.U
  })))
}
