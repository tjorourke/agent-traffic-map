// A figure that rolls to its new value and lights briefly when it changes.
import { useEffect, useRef, useState } from 'react'

const NUMBER = /\d[\d,]*/

export default function Count({ value }) {
  const [shown, set] = useState(value)
  const [bumps, bump] = useState(0)
  const old = useRef(value)
  useEffect(() => {
    const from = old.current
    if (from === value) return undefined
    old.current = value
    bump((n) => n + 1)
    const a = Number(NUMBER.exec(from)?.[0].replace(/,/g, ''))
    const b = Number(NUMBER.exec(value)?.[0].replace(/,/g, ''))
    if (document.documentElement.dataset.anim !== 'on' || !Number.isFinite(a) || !Number.isFinite(b)) { set(value); return undefined }
    let frame; let start
    const step = (now) => {
      start ??= now
      const k = Math.min(1, (now - start) / 600)
      set(k === 1 ? value : value.replace(NUMBER, Math.round(a + (b - a) * k).toLocaleString('en-GB')))
      if (k < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return <b key={bumps} className={bumps ? 'bumped' : undefined}>{shown}</b>
}
