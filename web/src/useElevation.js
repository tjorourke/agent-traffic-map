import { useCallback, useEffect, useRef, useState } from 'react'

const STIFFNESS = 150
const DAMPING = 19 // slightly under critical, for a small spring overshoot
const STAGGER = [0, 0, 55] // ms; floor 1 is the anchored base

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Floor separation (0 flat, 1 exploded) and height offsets, each on a damped
// spring. A new target keeps the current velocity, so it can be interrupted.
// SVG geometry is computed, so CSS cannot tween it.
export default function useElevation(raise) {
  const [state, set] = useState({ target: 0, floors: [0, 0, 0], lift: [0, 0, 0] })
  const sim = useRef({ pos: [0, 0, 0, 0, 0, 0], vel: [0, 0, 0, 0, 0, 0], to: [0, 0, 0, 0, 0, 0], target: 0, done: null, since: 0 })
  const frame = useRef(0)

  const emit = useCallback(() => {
    const s = sim.current
    set({ target: s.target, floors: s.pos.slice(0, 3).map((v) => Math.max(0, v)), lift: s.pos.slice(3) })
  }, [])

  const settle = useCallback(() => {
    const s = sim.current
    s.pos = [...s.to]; s.vel = s.vel.map(() => 0)
    emit()
    const done = s.done
    s.done = null
    done?.()
  }, [emit])

  const run = useCallback(() => {
    cancelAnimationFrame(frame.current)
    const s = sim.current
    if (reducedMotion()) { settle(); return }
    let last
    const step = (now) => {
      const dt = Math.min(0.032, last ? (now - last) / 1000 : 0.016)
      last = now
      let moving = false
      s.pos.forEach((p, i) => {
        if (i < 3 && now - s.since < STAGGER[i]) { moving = true; return }
        // Height offsets are in SVG units, elevation is a fraction.
        const scale = i < 3 ? 1 : 100
        s.vel[i] += (STIFFNESS * (s.to[i] - p) - DAMPING * s.vel[i]) * dt
        s.pos[i] += s.vel[i] * dt
        if (Math.abs(s.to[i] - s.pos[i]) > 0.003 * scale || Math.abs(s.vel[i]) > 0.02 * scale) moving = true
      })
      // Collapsing ends at flat, without bouncing below it.
      if (!moving || (s.done && s.target === 0 && s.pos.slice(0, 3).every((v) => v < 0.01))) { settle(); return }
      emit()
      frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }, [emit, settle])

  const go = useCallback((to, done) => {
    const s = sim.current
    s.target = to; s.done = done || null; s.since = performance.now()
    s.to.splice(0, 3, to, to, to)
    run()
  }, [run])

  const reset = useCallback(() => {
    cancelAnimationFrame(frame.current)
    const s = sim.current
    s.target = 0; s.done = null
    s.to.splice(0, 3, 0, 0, 0)
    settle()
  }, [settle])

  // Dragging a floor follows the pointer exactly, with no spring behind it.
  const jump = useCallback((values) => {
    const s = sim.current
    s.to.splice(3, 3, ...values)
    s.pos.splice(3, 3, ...values)
    s.vel.fill(0, 3)
    emit()
  }, [emit])

  useEffect(() => {
    const s = sim.current
    if (raise.every((r, i) => s.to[3 + i] === r)) return
    s.to.splice(3, 3, ...raise)
    run()
  }, [raise, run])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  return { ...state, go, reset, jump }
}
