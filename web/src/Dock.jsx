// One inspector dock, like the one in a browser's developer tools: a single tab
// bar, on the right or along the bottom, resizable and collapsible. Its place
// and size are remembered.
import { useEffect, useState } from 'react'

const DEFAULT = { pos: 'right', collapsed: false, right: 510, bottom: 320 }
const LIMIT = { right: [320, 760], bottom: [180, 640] }
const clamp = (pos, v) => Math.round(Math.max(LIMIT[pos][0], Math.min(LIMIT[pos][1], v)))

function useStored(KEY, right = DEFAULT.right) {
  const [dock, set] = useState(() => {
    const base = { ...DEFAULT, right }
    try {
      const d = { ...base, ...JSON.parse(localStorage.getItem(KEY)) }
      return { ...d, pos: d.pos === 'bottom' ? 'bottom' : 'right', right: clamp('right', d.right) || right, bottom: clamp('bottom', d.bottom) || DEFAULT.bottom }
    } catch { return base }
  })
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(dock)) } catch { /* private browsing */ }
  }, [KEY, dock])
  return [dock, set]
}

export function useDock(narrow) {
  const [open, setOpen] = useState(false) // the drawer on a narrow window
  const [dock, set] = useStored('afv-dock-skin', 440)
  // A narrow window has no room beside the canvas: the dock is a drawer under
  // it, shut until a tab is picked. The wide layout's place and state are kept.
  const drawer = { ...dock, pos: 'bottom', collapsed: !open, drawer: true }
  const setDrawer = (change) => {
    const next = typeof change === 'function' ? change(drawer) : change
    setOpen(!next.collapsed)
    set((d) => (d.bottom === next.bottom ? d : { ...d, bottom: next.bottom }))
  }
  return narrow ? [drawer, setDrawer] : [dock, set]
}

const Icon = ({ d }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d={d} /></svg>
)
const ICONS = { right: 'M2 3h12v10H2zM10 3v10', bottom: 'M2 3h12v10H2zM2 9.500h12', hide: 'M4 6l4 4 4-4', show: 'M4 10l4-4 4 4' }

export default function Dock({ dock, setDock, tabs, tab, onTab, children }) {
  const { pos, collapsed } = dock
  const size = dock[pos]
  const resize = (v) => setDock((d) => ({ ...d, [pos]: clamp(pos, v) }))
  const down = (e) => {
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const from = pos === 'right' ? e.clientX : e.clientY
    const move = (m) => resize(size + from - (pos === 'right' ? m.clientX : m.clientY))
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const key = (e) => {
    const step = { ArrowLeft: 20, ArrowUp: 20, ArrowRight: -20, ArrowDown: -20 }[e.key]
    if (!step) return
    e.preventDefault()
    e.stopPropagation()
    resize(size + step)
  }
  const style = collapsed ? undefined : pos === 'right' ? { width: size } : { height: size }
  return (
    <aside className={`dockpanel pos-${pos}${collapsed ? ' collapsed' : ''}${dock.drawer ? ' drawer' : ''}`} style={style} aria-label="Inspector dock" data-dock={collapsed ? 'collapsed' : pos}>
      {!collapsed && (
        <div className="dock-resize" role="separator" tabIndex={0} aria-label="Resize the inspector dock" aria-orientation={pos === 'right' ? 'vertical' : 'horizontal'}
          aria-valuenow={size} aria-valuemin={LIMIT[pos][0]} aria-valuemax={LIMIT[pos][1]} onPointerDown={down} onKeyDown={key} />
      )}
      <div className="dock-bar">
        <div className="dock-tabs" role="tablist" aria-label="Inspector tabs">
          {tabs.map((t) => (
            <span key={t.id} className={`dock-tab${tab === t.id ? ' on' : ''}`}>
              <button role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} onClick={() => { onTab(t.id); if (collapsed) setDock((d) => ({ ...d, collapsed: false })) }}>{t.label}</button>
              {t.onClose && <button className="tab-close" aria-label={`Close ${t.label}`} onClick={t.onClose}>✕</button>}
            </span>
          ))}
        </div>
        <div className="dock-controls" role="group" aria-label="Dock position">
          {!dock.drawer && ['right', 'bottom'].map((p) => (
            <button key={p} aria-label={`Dock ${p}`} title={`Dock ${p}`} aria-pressed={!collapsed && pos === p} onClick={() => setDock((d) => ({ ...d, pos: p, collapsed: false, back: undefined }))}><Icon d={ICONS[p]} /></button>
          ))}
          <button aria-label={collapsed ? 'Expand dock' : 'Collapse'} title={collapsed ? 'Expand dock' : 'Collapse'} onClick={() => setDock((d) => ({ ...d, collapsed: !d.collapsed }))}><Icon d={collapsed ? ICONS.show : ICONS.hide} /></button>
        </div>
      </div>
      {!collapsed && <div className="dock-body" role="tabpanel" aria-labelledby={`tab-${tab}`} data-tab={tab}>{children}</div>}
    </aside>
  )
}
