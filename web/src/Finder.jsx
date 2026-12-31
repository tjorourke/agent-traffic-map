// Find an agent, at the top of the Agents column and of the Agents tab: the
// search box with the namespace beside it. The text
// and the namespace are the shared filters, so typing narrows what is drawn;
// Enter or a click on a match focuses that agent.
import { useEffect, useId, useState } from 'react'
import IdDot from './Identity.jsx'
import { LIFE, friendly } from './lib.js'

const SHOWN = 8

// Names that start with the text, then names that hold it, then namespace matches.
const rank = (a, needle) => (a.name.toLowerCase().startsWith(needle) ? 0 : a.name.toLowerCase().includes(needle) ? 1 : 2)

export default function Finder({ text, needle, ns, namespaces, matches, setFilter, onPick, present, children }) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const list = needle ? [...matches].sort((a, b) => rank(a, needle) - rank(b, needle) || a.name.localeCompare(b.name)).slice(0, SHOWN) : []
  const active = Math.min(at, Math.max(0, list.length - 1))
  const shown = open && !!needle

  useEffect(() => {
    if (!shown) return undefined
    const click = (e) => !e.target.closest('.finder-search') && setOpen(false)
    window.addEventListener('pointerdown', click)
    return () => window.removeEventListener('pointerdown', click)
  }, [shown])

  const pick = (a) => { setOpen(false); onPick(a.name) }
  const type = (v) => { setFilter('agent', v); setAt(0); setOpen(true) }
  const key = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      if (list.length) setAt((active + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length)
    } else if (e.key === 'Enter' && list.length) {
      e.preventDefault()
      pick(list[active])
    } else if (e.key === 'Escape' && (shown || text)) {
      // Closes the list, then clears the text, before Escape reaches the focused agent.
      e.preventDefault()
      e.stopPropagation()
      if (shown) setOpen(false)
      else type('')
    }
  }

  return (
    <div className="finder" role="search">
      <div className={`finder-search${text ? ' active' : ''}`} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
        <input type="text" value={text} placeholder="Find agent or namespace" aria-label="Agent or namespace search" spellCheck="false" autoComplete="off"
          role="combobox" aria-expanded={shown} aria-controls={`${uid}-list`} aria-activedescendant={shown && list.length ? `${uid}-${active}` : undefined}
          onChange={(e) => type(e.target.value)} onFocus={() => setOpen(true)} onKeyDown={key} />
        {needle && <span className="finder-count" role="status">{matches.length} {matches.length === 1 ? 'match' : 'matches'}</span>}
        {text && <button className="finder-clear" aria-label="Clear search" title="Clear search" onClick={(e) => { type(''); e.currentTarget.parentElement.querySelector('input').focus() }}>×</button>}
        {shown && (
          <ul className="finder-list" id={`${uid}-list`} role="listbox" aria-label="Matching agents">
            {list.map((a, i) => (
              <li key={a.name} id={`${uid}-${i}`} role="option" aria-selected={i === active} data-match={a.name}
                onPointerDown={(e) => e.preventDefault()} onPointerMove={() => setAt(i)} onClick={() => pick(a)}>
                <b><IdDot name={a.name} />{friendly(a.name, present)}</b>
                <span>{a.namespace}</span>
                <em className={`life-${a.state.toLowerCase()}`}>{LIFE[a.state] || '!'} {a.state}</em>
              </li>
            ))}
            {matches.length > list.length && <li className="finder-more" role="presentation">{matches.length - list.length} more. Keep typing.</li>}
            {!matches.length && <li className="finder-more" role="presentation">No agents match.</li>}
          </ul>
        )}
      </div>
      <select value={ns} className={ns ? 'on' : ''} onChange={(e) => setFilter('ns', e.target.value)} aria-label="Namespace">
          <option value="">All namespaces</option>
          {namespaces.map((n) => <option key={n}>{n}</option>)}
        </select>
      {children}
    </div>
  )
}
