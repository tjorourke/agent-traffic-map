// LLM token totals. Live figures are the server's exact sums from
// genai_spans for the window; Party and Replay add up the model calls on
// screen. MCP calls have no token figure anywhere.
import { useEffect, useState } from 'react'
import { api, isBlocked } from './lib.js'

export function useTokens(range, on) {
  const [report, set] = useState(null)
  useEffect(() => {
    set(null)
    if (!on) return undefined
    let stop = false
    const load = () => api(`/api/tokens?range=${range}`).then((r) => !stop && set(r)).catch((e) => !stop && set({ error: e.message, rows: [] }))
    load()
    const t = setInterval(load, 10000)
    return () => { stop = true; clearInterval(t) }
  }, [range, on])
  return report
}

export function rowsFromEvents(events) {
  const seen = new Set()
  return events.flatMap((e) => {
    if (e.flowType !== 'llm' || isBlocked(e) || e.hop.startsWith('sandbox>') || seen.has(e.id)) return []
    seen.add(e.id)
    const input = e.inputTokens || 0
    const output = e.outputTokens || 0
    const total = input + output || e.tokens || 0
    return [{ namespace: e.atespace || '', agent: e.actor, model: e.model || e.target, input, output, total, calls: 1, unreported: total ? 0 : 1 }]
  })
}

const FIELDS = ['input', 'output', 'total', 'calls', 'unreported']
const add = (a, b) => { for (const f of FIELDS) a[f] += b[f] || 0; return a }
const blank = (more) => ({ input: 0, output: 0, total: 0, calls: 0, unreported: 0, ...more })

function rollup(rows, keys) {
  const by = new Map()
  for (const r of rows) {
    const id = keys.map((k) => r[k]).join('\u0000')
    if (!by.has(id)) by.set(id, blank(Object.fromEntries(keys.map((k) => [k, r[k]]))))
    add(by.get(id), r)
  }
  return [...by.values()].sort((a, b) => b.total - a.total || String(a[keys[0]]).localeCompare(String(b[keys[0]])))
}

// keep narrows the rows to the agents the filters leave on screen.
export function summarise(rows, keep = () => true) {
  const list = rows.filter(keep)
  return {
    agents: rollup(list, ['namespace', 'agent']),
    models: rollup(list, ['model']),
    namespaces: rollup(list, ['namespace']),
    total: list.reduce(add, blank()),
  }
}
