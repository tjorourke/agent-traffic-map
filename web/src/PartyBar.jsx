// Playback for the Party scenario. Reset sits in the overflow menu, where a
// stray click on stage cannot reach it.
import { useEffect, useState } from 'react'
import { SCALES } from './finance.js'
import Scrub from './Scrub.jsx'
import { num } from './lib.js'

export default function PartyBar({ player, steps, scale, setScale }) {
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    if (!menu) return undefined
    const close = (e) => (e.type === 'keydown' ? e.key === 'Escape' : !e.target.closest('.overflow')) && setMenu(false)
    window.addEventListener('keydown', close)
    window.addEventListener('pointerdown', close)
    return () => { window.removeEventListener('keydown', close); window.removeEventListener('pointerdown', close) }
  }, [menu])
  return (
    <div className="playback partybar" role="group" aria-label="Scenario controls">
      <button className="play" onClick={player.toggle} aria-label={player.playing ? 'Pause' : 'Play'}>{player.playing ? '❚❚ Pause' : '▶ Play'}</button>
      <button onClick={player.prev} aria-label="Prev step" title="Previous step">⏮</button>
      <button onClick={player.next} aria-label="Next step" title="Next step">⏭</button>
      <Scrub steps={steps} index={player.index} seek={player.seek} label="Scenario position" />
      <select value={player.speed} onChange={(e) => player.setSpeed(Number(e.target.value))} aria-label="Speed">
        {[0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}
      </select>
      <div className="fleet">
        <span>Fleet size</span>
        <div className="seg" role="group" aria-label="Fleet size">
          {Object.keys(SCALES).map(Number).map((n) => <button key={n} className={scale === n ? 'on' : ''} aria-pressed={scale === n} aria-label={`${num(n)} agents`} title={`${num(n)} agents`} onClick={() => setScale(n)}>{n >= 1000 ? `${n / 1000}k` : n}</button>)}
        </div>
      </div>
      <div className="overflow">
        <button aria-label="More scenario controls" aria-expanded={menu} title="More" onClick={() => setMenu(!menu)}>⋯</button>
        {menu && (
          <div className="popover" role="menu">
            <button role="menuitem" onClick={() => { player.reset(); setMenu(false) }}>↺ Reset to step 1</button>
          </div>
        )}
      </div>
    </div>
  )
}
