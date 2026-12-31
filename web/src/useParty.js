// The Party scenario's playback and scale. It lives above both views, so a view
// switch keeps the step, the slot allocation and whether it is playing.
import { useEffect, useMemo, useRef, useState } from 'react'
import usePlayer from './usePlayer.js'
import { financeSteps } from './finance.js'

export default function useParty(active) {
  const base = useRef(Date.now())
  const steps = useMemo(() => financeSteps(base.current), [])
  const player = usePlayer(steps, { loop: true })
  const [scale, setScale] = useState(20)
  const { setPlaying } = player
  // Entering Party starts it; leaving stops it.
  useEffect(() => { setPlaying(active) }, [active, setPlaying])
  return { steps, player, scale, setScale }
}
