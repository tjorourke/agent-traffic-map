// The seven day history behind the Activity tab and the MCP server grid. Read only
// while one of them is open.
import { useEffect, useState } from 'react'
import { api } from './lib.js'

// Read once for the bypass history, then every minute while a panel shows it.
export default function useActivity(on, open) {
  const [state, set] = useState({ data: null, error: '', loading: false })
  useEffect(() => {
    if (!on) return undefined
    let stop = false
    const load = () => {
      set((s) => ({ ...s, loading: true }))
      api('/api/activity')
        .then((data) => !stop && set({ data, error: '', loading: false }))
        .catch((e) => !stop && set((s) => ({ ...s, error: e.message, loading: false })))
    }
    load()
    const t = setInterval(load, open ? 60000 : 600000)
    return () => { stop = true; clearInterval(t) }
  }, [on, open])
  return state
}

// The simulated scenario has no cluster history: the same rows from its events.
export function usesFromEvents(events, server, spaces) {
  const by = new Map()
  for (const e of events) {
    if (e.flowType !== 'mcp' || e.target !== server || e.hop.startsWith('sandbox>')) continue
    const u = by.get(e.actor) || by.set(e.actor, { agent: e.actor, namespace: spaces.get(e.actor) || e.atespace || '', calls: 0, allowed: 0, denied: 0, errors: 0, names: new Map() }).get(e.actor)
    u.last = e.ts
    if (e.tool) { u.calls++; u.names.set(e.tool, (u.names.get(e.tool) || 0) + 1) }
    u[e.verdict === 'block' ? 'denied' : e.verdict === 'error' ? 'errors' : 'allowed']++
  }
  return [...by.values()].map(({ names, ...u }) => ({ ...u, tools: [...names].map(([name, n]) => ({ name, n })) }))
}
