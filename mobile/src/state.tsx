import * as Haptics from 'expo-haptics'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { scheduleRefresh } from './background'
import { allowNotifications } from './notify'
import { ERROR_TEXT, StatusError, type Connection } from './shared/client'
import { DEMO_STEPS, demoFinished, demoSnapshot, demoTime, speedClock, startClock, stepIndexAt, toggleClock, type DemoClock, type DemoSpeed } from './shared/demo'
import type { Health, Snapshot } from './shared/model'
import { change } from './shared/rules'
import { sample } from './shared/sample'
import { clearLast, loadLast, loadSettings, saveConnection, saveDemo, usesSample, type Demo, type Settings } from './storage'
import { syncStory } from './story'
import { sync } from './sync'
import { publishConnection, publishDemoStep, publishToWidgets } from './widgets/publish'

/** How often the open app asks the server. The background task is far slower: see background.ts. */
const POLL_MS = 15000

/** The finance demo while it is on screen: a scripted story with made-up data. */
export interface Story {
  /** The step showing, from 0. */
  step: number
  steps: number
  paused: boolean
  /** The story has reached its end and is holding its last step. */
  done: boolean
  speed: DemoSpeed
  /** For a view that draws progress: story seconds come from demoTime(clock). */
  clock: DemoClock
}

interface Store {
  /** Null only while connected to a server that has not answered yet. */
  snapshot: Snapshot | null
  /** True when the figures are the app's own samples. */
  sampleData: boolean
  demo: Demo
  lastSample?: Health
  setDemo: (d: Demo) => void
  serverUrl: string
  token: string
  connect: (c: Connection) => void
  refreshing: boolean
  error: string
  /** When the snapshot on screen was fetched or made. */
  updatedAt: number
  /** Goes up with every refresh that returned, so a view can re-run its attention animation. */
  beat: number
  refresh: () => Promise<void>
  /** Null unless the finance demo is playing or paused. While it is, `snapshot` is the story's. */
  story: Story | null
  playStory: () => void
  toggleStory: () => void
  restartStory: () => void
  setStorySpeed: (s: DemoSpeed) => void
  /** Ends the demo. What was showing before (the server or a sample state) comes back. */
  stopStory: () => void
}

const Ctx = createContext<Store | null>(null)

function buzz(prev: Health | undefined, next: Health) {
  const c = change(prev, next)
  if (c === 'none') return
  const kind = c === 'better' ? Haptics.NotificationFeedbackType.Success
    : next === 'incident' ? Haptics.NotificationFeedbackType.Error
    : Haptics.NotificationFeedbackType.Warning
  Haptics.notificationAsync(kind).catch(() => {})
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [live, setLive] = useState<Snapshot | null>(null)
  const liveRef = useRef<Snapshot | null>(null)
  liveRef.current = live
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState(Date.now())
  const [beat, setBeat] = useState(0)
  // A choice made before the saved settings have loaded (a link opened the app) wins over them.
  const early = useRef<Partial<Settings>>({})
  const lastSampleRef = useRef<Health | undefined>(undefined)
  const [clock, setClock] = useState<DemoClock | null>(null)
  const [step, setStep] = useState(0)
  const playing = clock !== null

  useEffect(() => {
    loadSettings()
      .catch((): Settings => ({ serverUrl: '', token: '', demo: 'healthy' }))
      .then(async (s) => {
        const merged = { ...s, ...early.current }
        if (early.current.demo && early.current.demo !== 'off') merged.lastSample = early.current.demo
        else if (early.current.demo === 'off') merged.lastSample = early.current.lastSample ?? s.lastSample ?? 'warning'
        lastSampleRef.current = merged.lastSample ?? (merged.demo !== 'off' ? merged.demo : 'warning')
        if (!usesSample(merged)) setLive(await loadLast())
        setSettings(merged)
      })
    scheduleRefresh()
    // A demo cut short by the app being closed must not stay on the widget or keep raising alerts.
    syncStory(null)
  }, [])

  const sampleData = playing || !settings || usesSample(settings)
  const demoState: Health = settings && settings.demo !== 'off' ? settings.demo : 'healthy'
  const shown = useMemo(() => sample(demoState), [demoState])
  // Made once per step, at the moment the step comes on screen, so its alerts are timed from then.
  const told = useMemo(() => (playing ? demoSnapshot(step) : null), [playing, step])
  const snapshot = !settings ? null : told ?? (sampleData ? shown : live)

  const refresh = useCallback(async () => {
    if (!settings) return
    setRefreshing(true)
    try {
      if (playing || usesSample(settings)) {
        // Long enough to see the indicator. Sample data has nothing to fetch.
        await new Promise((r) => setTimeout(r, 700))
      } else {
        setLive(await sync(settings))
        setError('')
      }
      setUpdatedAt(Date.now())
      setBeat((b) => b + 1)
    } catch (e) {
      setError(e instanceof StatusError ? e.message : ERROR_TEXT.network)
    } finally {
      setRefreshing(false)
    }
  }, [settings, playing])

  // Ask when the connection changes, when the app comes back to the front, and every few seconds while it is open.
  useEffect(() => {
    if (!settings) return
    // During the demo the server is left alone, so its answers cannot land on the widgets half way through the story.
    publishConnection(settings, playing || usesSample(settings))
    if (playing || usesSample(settings)) {
      setError('')
      return
    }
    // Coming back from the demo: the widgets get the last real answer at once, and a fresh one follows.
    if (liveRef.current) publishToWidgets(liveRef.current)
    refresh()
    let timer: ReturnType<typeof setInterval> | null = setInterval(refresh, POLL_MS)
    const sub = AppState.addEventListener('change', (s) => {
      if (timer) clearInterval(timer)
      timer = null
      if (s === 'active') {
        refresh()
        timer = setInterval(refresh, POLL_MS)
      }
    })
    return () => {
      if (timer) clearInterval(timer)
      sub.remove()
    }
  }, [settings, refresh, playing])

  // Sample snapshots go to the widgets from here. Server ones are handed over by sync().
  useEffect(() => {
    if (settings && sampleData && !playing) publishToWidgets(shown)
  }, [settings, sampleData, shown, playing])

  // The demo. Its notifications and the widget's timeline are handed to the system whenever the clock
  // changes, so they keep time in the background; the timer below only moves what is on screen.
  useEffect(() => {
    if (clock) syncStory(clock)
  }, [clock])
  useEffect(() => {
    if (!clock) return
    const tick = () => {
      const t = demoTime(clock)
      setStep(stepIndexAt(t))
      if (!clock.paused && demoFinished(t)) setClock(toggleClock(clock))
    }
    tick()
    if (clock.paused) return
    const timer = setInterval(tick, 250)
    return () => clearInterval(timer)
  }, [clock])
  useEffect(() => {
    if (!told) return
    setUpdatedAt(Date.now())
    publishDemoStep(told)
  }, [told])

  const playingRef = useRef(false)
  playingRef.current = playing
  const stopStory = useCallback(() => {
    if (!playingRef.current) return
    setClock(null)
    syncStory(null)
    setUpdatedAt(Date.now())
  }, [])
  const playStory = useCallback(() => {
    // Asked first, so the system's question does not use up the opening of the story.
    allowNotifications().catch(() => false).then(() => { setStep(0); setClock(startClock()) })
  }, [])
  const toggleStory = useCallback(() => setClock((c) => (c ? toggleClock(c) : c)), [])
  const restartStory = useCallback(() => setClock((c) => (c ? startClock(c.speed) : c)), [])
  const setStorySpeed = useCallback((speed: DemoSpeed) => setClock((c) => (c && c.speed !== speed ? speedClock(c, speed) : c)), [])
  const story = useMemo<Story | null>(() => clock && {
    step, steps: DEMO_STEPS.length, paused: clock.paused, done: clock.paused && demoFinished(clock.t), speed: clock.speed, clock,
  }, [clock, step])

  const felt = useRef<Health | undefined>(undefined)
  useEffect(() => {
    if (!snapshot) return
    buzz(felt.current, snapshot.health)
    felt.current = snapshot.health
  }, [snapshot])

  const setDemo = useCallback((demo: Demo) => {
    stopStory()
    if (demo !== 'off') lastSampleRef.current = demo
    const lastSample = lastSampleRef.current
    early.current.demo = demo
    if (lastSample) early.current.lastSample = lastSample
    setSettings((s) => (s ? { ...s, demo, lastSample: lastSample ?? s.lastSample } : s))
    setUpdatedAt(Date.now())
    saveDemo(demo, lastSample)
  }, [stopStory])

  const connect = useCallback((c: Connection) => {
    stopStory()
    const next = { serverUrl: c.serverUrl.trim(), token: c.token.trim() }
    const demo: Demo = next.serverUrl && next.token ? 'off' : 'healthy'
    if (demo !== 'off') lastSampleRef.current = demo
    const lastSample = lastSampleRef.current
    early.current = { ...early.current, ...next, demo, lastSample }
    // Another server's alerts and cursor mean nothing to this one.
    setLive(null)
    clearLast()
    setSettings({ ...next, demo, lastSample })
    saveConnection(next)
    saveDemo(demo, lastSample)
  }, [stopStory])

  const value = useMemo<Store>(() => ({
    snapshot, sampleData, demo: settings?.demo ?? 'healthy', lastSample: settings?.lastSample ?? 'warning', setDemo,
    serverUrl: settings?.serverUrl ?? '', token: settings?.token ?? '', connect,
    refreshing, error, updatedAt, beat, refresh,
    story, playStory, toggleStory, restartStory, setStorySpeed, stopStory,
  }), [snapshot, sampleData, settings, setDemo, connect, refreshing, error, updatedAt, beat, refresh, story, playStory, toggleStory, restartStory, setStorySpeed, stopStory])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
