// Filters behind one button: window, pool, Top-N and the flow types. Agent search
// and namespace sit beside it (Finder). Top-N is left out where every agent is
// shown anyway.
import { useEffect, useState } from 'react'
import { TOP_CHOICES } from './model.js'
import { FLOWS } from './lib.js'

const TOGGLES = {
  substrate: 'Substrate pools', llm: 'LLM', mcp: 'MCP tools', a2a: 'A2A', cred: 'Credentials and identity',
  egress_allow: 'Egress allowed', egress_block: 'Egress blocked',
}

export default function FilterBar({ view, setFilter, clearFilters, off, toggleFlow, party, windows, span, setSpan }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return undefined
    const key = (e) => e.key === 'Escape' && setOpen(false)
    const click = (e) => !e.target.closest('.filters-menu') && setOpen(false)
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', click)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('pointerdown', click) }
  }, [open])
  const count = (view.pool ? 1 : 0) + off.size
  return (
    <div className="filters-menu">
      <button className={open || count ? 'on' : ''} aria-expanded={open} onClick={() => setOpen(!open)}>Filters{count ? ` (${count})` : ''} ▾</button>
      {open && (
        <div className="popover" role="dialog" aria-label="Filters">
          {setSpan && (
            <label>Window
              <select value={span} onChange={(e) => setSpan(e.target.value)} aria-label="Window">{windows.map((k) => <option key={k} value={k}>Last {k}</option>)}</select>
            </label>
          )}
          <select value={view.pool} onChange={(e) => setFilter('pool', e.target.value)} aria-label="Worker pool">
            <option value="">All worker pools</option>
            {view.options.pools.map((n) => <option key={n}>{n}</option>)}
          </select>
          {!party && (
            <select value={view.top} onChange={(e) => setFilter('top', Number(e.target.value))} aria-label="Top-N agents shown per pool">
              {TOP_CHOICES.map((n) => <option key={n} value={n}>Top {n} agents</option>)}
            </select>
          )}
          <h3>Flow types</h3>
          {Object.entries(TOGGLES).map(([k, label]) => (
            <button key={k} className={`toggle flow-${k}`} aria-pressed={!off.has(k)} onClick={() => toggleFlow(k)} title={`${off.has(k) ? 'Show' : 'Hide'} ${FLOWS[k]}`}>
              <i />{label}
            </button>
          ))}
          {(view.ns || view.pool || view.needle) && <button onClick={clearFilters}>Clear filters</button>}
        </div>
      )}
    </div>
  )
}
