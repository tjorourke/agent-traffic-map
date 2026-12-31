// The paths of the flat view. Every call goes through agentgateway, so lines are
// bundled: agents of a namespace join, the bundles enter agentgateway together,
// and one trunk leaves it for each kind of destination. A strand is one agent's
// share of that route; a track is a strand picked out in full.
import { STAGES, blockedAt, route } from './model.js'
import { destOf } from './flow.js'
import { stagesOf } from './story.js'
import { isBlocked, isTraffic } from './lib.js'
import { rounded } from './routes.js'

export const MAX_AGENTS = 8
const DESTS = ['mcp', 'a2a', 'llm']

export function trackOf(e, snap) {
  if (!isTraffic(e)) return null
  const dest = destOf(e)
  if (!dest) return null
  const blocked = isBlocked(e)
  const base = { agent: e.actor, target: e.target, blocked, ts: e.ts, n: 1 }
  if (e.bypass) return { ...base, key: `${e.actor}|bypass|${e.bypass}|${blocked}`, dest: e.bypass, bypass: e.bypass }
  if (dest === 'allow' || dest === 'block') return { ...base, key: `${e.actor}|${dest}|${!!e.external}`, dest, external: !!e.external }
  const stages = stagesOf(e, snap)
  const deep = Math.max(0, ...Object.keys(stages).map((s) => STAGES.indexOf(s)))
  if (dest === 'idp' || dest === 'kc' || dest === 'provider') return { ...base, key: `${e.actor}|${dest}`, dest: '', deep, identity: true }
  const stop = blocked && route(e).lane === 'gateway' ? blockedAt(e) : ''
  const wanted = DESTS.includes(e.flowType) ? e.flowType : 'mcp'
  return { ...base, key: `${e.actor}|${wanted}|${stop}|${deep}`, dest: wanted, stop, deep: stop ? STAGES.indexOf(stop) : deep }
}

// One track for each different path, newest first, for at most MAX_AGENTS agents.
export function tracksOf(events, snap, { agents = MAX_AGENTS, each = Infinity } = {}) {
  const out = new Map()
  const per = new Map()
  for (let i = events.length - 1; i >= 0; i--) {
    const t = trackOf(events[i], snap)
    if (!t || t.identity) continue
    const have = out.get(t.key)
    if (have) { have.n++; continue }
    if (!per.has(t.agent) && per.size >= agents) continue
    if ((per.get(t.agent) || 0) >= each) continue
    per.set(t.agent, (per.get(t.agent) || 0) + 1)
    out.set(t.key, t)
  }
  return [...out.values()]
}

const MAX_STRANDS = 200 // a fleet of thousands is sampled by volume
export const RECENT = 5 * 60e3 // what "recent" means for the live dot rate

// Every agent's path to every place it has called, weighted by call volume.
export function mesh(events, snap, now = Date.now()) {
  const out = new Map()
  for (const e of events) {
    const t = trackOf(e, snap)
    if (!t || t.identity) continue
    const key = t.bypass ? t.key : t.dest === 'allow' || t.dest === 'block' ? t.key : `${t.agent}|${t.dest}|${t.stop}|${t.deep}`
    let s = out.get(key)
    if (!s) out.set(key, s = { ...t, key, n: 0, recent: 0, targets: new Set() })
    s.n++
    if (now - new Date(t.ts).getTime() < RECENT) s.recent++
    s.targets.add(t.target)
  }
  return [...out.values()].sort((a, b) => b.n - a.n).slice(0, MAX_STRANDS)
}

// Dots per second for a strand: in proportion to its calls, never more than one
// every 1.6s, and none at all without a call to show.
export function rates(strands, live) {
  const of = (s) => (live ? s.recent : s.n)
  const max = Math.max(1, ...strands.map(of))
  return new Map(strands.map((s) => [s.key, of(s) ? Math.max(0.06, (0.6 * of(s)) / max) : 0]))
}

const cubic = (a, b, c) => `C${a} ${b} ${c}`

// One route, o pixels from the middle of its bundle.
function shape(t, g, y0, j, o) {
  const edge = g.zones.substrate.r
  const level = g.nodes.auth.cy
  const gx = g.zones.gateway.x
  const jy = j.y + o
  const join = `M${[edge, y0]}${cubic([edge + 14, y0], [j.x - 10, jy], [j.x, jy])}`
  const end = g.zones.dest.x + 10
  const port = [edge, y0]
  if (t.bypass) {
    const y = g.corridor + o
    const out = g.zones.gateway.r + 2
    const ty = g.nodes[t.dest].cy + 14 + o
    const run = `${join}${cubic([gx - 14, jy], [gx - 34, y], [gx - 4, y])}`
    const up = cubic([end - 26, y], [out + 2, ty], [end, ty])
    return t.blocked
      ? { port, solid: `${run}H${g.zones.gateway.r - 12}`, after: `M${g.zones.gateway.r - 12},${y}H${out}${up}`, cross: [g.zones.gateway.r - 12, y] }
      : { port, solid: `${run}H${out}${up}`, arrow: true }
  }
  if (t.dest === 'allow' || t.dest === 'block') {
    const n = g.nodes[t.dest]
    const y = n.cy + o
    const ext = t.external ? `M${n.r},${y}H${g.nodes.ext.x}` : ''
    const to = (x) => `${join}${cubic([gx - 8, jy], [gx - 30, y], [x, y])}`
    return t.dest === 'block'
      ? { port, solid: to(g.rail.x), after: `M${g.rail.x},${y}H${n.x}${ext}`, cross: [g.rail.x, y] }
      : { port, solid: `${to(n.x)}${ext}`, arrow: true }
  }
  const stage = g.nodes[STAGES[t.deep]]
  const y1 = level + o
  const y2 = stage.cy + o
  const rx = g.rail.x - o * 0.7
  const enter = `${join}${cubic([j.x + 26, jy], [gx - 22, y1], [gx + 4, y1])}`
  // Into the gateway as one bundle, then down the rail to the deepest check.
  const down = t.deep ? `${enter}L${[rx - 8, y1]}Q${[rx, y1]} ${[rx, y1 + 8]}L${[rx, y2 - 8]}Q${[rx, y2]} ${[rx + 8, y2]}` : enter
  if (t.identity) return { port, solid: `${down}L${[stage.x, y2]}` }
  const ty = g.nodes[t.dest].cy + o
  const out = g.zones.gateway.r - 4
  const onward = `L${[stage.r, y2]}${cubic([out + 26, y2], [end - 40, ty], [end - 10, ty])}L${[end, ty]}`
  if (t.stop) {
    const cx = t.current ? g.rail.x : g.rail.x + 21
    return { port, solid: `${down}L${[cx, y2]}`, after: `M${cx},${y2}H${stage.x}${onward}`, cross: [cx, y2] }
  }
  return { port, solid: `${down}L${[stage.x, y2]}${onward}`, arrow: true }
}

// Lines and marks for every track or strand. leads: agent -> { pts, y }, from its
// card to the edge of the Agents panel. gap is the space between two agents in a
// bundle and spaceOf names the namespace whose bundle an agent joins.
export function draw(tracks, g, leads, { gap, spaceOf = () => '' } = {}) {
  const names = [...new Set(tracks.map((t) => t.agent))]
  const level = g.nodes.auth.cy
  const start = new Map(names.map((n) => [n, leads.get(n)?.y ?? level]))
  names.sort((a, b) => start.get(a) - start.get(b))
  const space = gap ?? Math.min(4.5, 30 / names.length)
  const mid = (names.length - 1) / 2
  const lane = new Map(names.map((n, i) => [n, (i - mid) * space]))
  const groups = new Map()
  for (const n of names) groups.set(spaceOf(n), [...(groups.get(spaceOf(n)) || []), start.get(n)])
  const joins = new Map([...groups].map(([ns, ys]) => [ns, {
    x: g.zones.substrate.r + 24,
    y: Math.round(Math.min(g.h - 30, Math.max(40, ys.reduce((a, b) => a + b, 0) / ys.length))),
  }]))
  return tracks.map((t) => ({ ...t, space: spaceOf(t.agent), join: joins.get(spaceOf(t.agent)), ...shape(t, g, start.get(t.agent), joins.get(spaceOf(t.agent)), lane.get(t.agent)) }))
}

// The soft bands behind the strands, as wide as the calls they carry: one for
// each namespace into agentgateway, one for each kind of destination out of it.
export function trunks(lines, g) {
  const sum = (key) => {
    const out = new Map()
    for (const t of lines) if (!t.bypass && key(t)) out.set(key(t), [(out.get(key(t))?.[0] || 0) + t.n, t])
    return [...out]
  }
  const inward = sum((t) => `ns:${t.space}`)
  const onward = sum((t) => !t.stop && ['mcp', 'a2a', 'llm'].includes(t.dest) && t.dest)
  const max = Math.max(1, ...inward.map((x) => x[1][0]), ...onward.map((x) => x[1][0]))
  const width = (n) => 4 + 12 * Math.sqrt(n / max)
  const gx = g.zones.gateway.x
  const level = g.nodes.auth.cy
  return [
    ...inward.map(([key, [n, t]]) => ({ key, width: width(n), d: `M${[t.join.x, t.join.y]}${cubic([t.join.x + 26, t.join.y], [gx - 22, level], [gx + 4, level])}H${g.rail.x - 8}` })),
    ...onward.map(([key, [n, t]]) => {
      const stage = g.nodes[STAGES[t.deep]]
      const ty = g.nodes[key].cy
      const end = g.zones.dest.x + 10
      return { key, width: width(n), d: `M${[stage.r, stage.cy]}${cubic([g.zones.gateway.r + 22, stage.cy], [end - 40, ty], [end - 10, ty])}H${end}` }
    }),
  ]
}
