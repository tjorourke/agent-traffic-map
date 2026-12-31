// Position and playback over a list of hops. Sub-millisecond spans still dwell
// long enough to be seen; the caption keeps the measured time.
import { useCallback, useEffect, useState } from 'react'

const dwell = (step) => Math.min(3500, Math.max(1600, step?.durMs || 0))

export default function usePlayer(steps, { loop = false } = {}) {
  const [pos, setPos] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const last = Math.max(0, steps.length - 1)
  const index = Math.min(pos, last)

  useEffect(() => {
    if (!playing || !steps.length) return undefined
    if (index >= last && !loop) { setPlaying(false); return undefined }
    const t = setTimeout(() => setPos(index >= last ? 0 : index + 1), dwell(steps[index]) / speed)
    return () => clearTimeout(t)
  }, [playing, index, last, speed, steps, loop])

  const seek = useCallback((i) => { setPlaying(false); setPos(Math.max(0, i)) }, [])
  const start = useCallback((i, play) => { setPos(i); setPlaying(play) }, [])
  const toggle = () => {
    if (!playing && index >= last) setPos(0)
    setPlaying(!playing)
  }
  return { index, playing, setPlaying, speed, setSpeed, seek, start, toggle, next: () => seek(loop && index >= last ? 0 : Math.min(last, index + 1)), prev: () => seek(loop && index === 0 ? last : index - 1), reset: () => seek(0) }
}
