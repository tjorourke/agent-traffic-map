// Each agent's own colour, the same everywhere it appears. It comes from a hash
// of namespace/name, so it never changes between reloads or as agents come and
// go. The twelve colours were picked to stay apart on white under normal,
// protan and deutan vision, and to stay clear of the denied red and the bypass
// amber. The name is always beside the dot, so colour is never the only clue.
export const PALETTE = ['#a7547e', '#829919', '#1a97fc', '#2b3cad', '#225c13', '#7e0f7a', '#765ad4', '#41a09b', '#906e30', '#c369d7', '#4978a7', '#c57e73']
// Chosen so that agents which run at the same time rarely share a colour.
const SEED = 49702

export function hash(text, seed = SEED) {
  let h = seed >>> 0
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0
  h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0
  return (h ^ (h >>> 13)) >>> 0
}

const spaces = new Map() // agent name -> namespace, as first seen in the current data
export function register(agents, events = []) {
  for (const a of agents) if (a.namespace) spaces.set(a.name, a.namespace)
  for (const e of events) if (e.atespace && !spaces.has(e.actor)) spaces.set(e.actor, e.atespace)
}
export const ink = (name) => PALETTE[hash(`${spaces.get(name) || ''}/${name}`) % PALETTE.length]
export const inked = (name) => ({ '--id': ink(name) })

export default function IdDot({ name }) {
  return <i className="id-dot" style={inked(name)} data-id-dot={name} aria-hidden="true" />
}
