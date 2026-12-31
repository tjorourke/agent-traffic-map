import * as Haptics from 'expo-haptics'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { scheduleRefresh } from './background'
import { ERROR_TEXT, StatusError, type Connection } from './shared/client'
import type { Health, Snapshot } from './shared/model'
import { change } from './shared/rules'
import { sample } from './shared/sample'
import { clearLast, loadLast, loadSettings, saveConnection, saveDemo, usesSample, type Demo, type Settings } from './storage'
import { sync } from './sync'
import { publishConnection, publishToWidgets } from './widgets/publish'

/** How often the open app asks the server. The background task is far slower: see background.ts. */
const POLL_MS = 15000

interface Store {
  /** Null only while connected to a server that has not answered yet. */
  snapshot: Snapshot | null
  /** True when the figures are the app's own samples. */
  sampleData: boolean
  demo: Demo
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
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState(Date.now())
  const [beat, setBeat] = useState(0)
  // A choice made before the saved settings have loaded (a link opened the app) wins over them.
  const early = useRef<Partial<Settings>>({})

  useEffect(() => {
    loadSettings()
      .catch((): Settings => ({ serverUrl: '', token: '', demo: 'healthy' }))
      .then(async (s) => {
        const merged = { ...s, ...early.current }
        if (!usesSample(merged)) setLive(await loadLast())
        setSettings(merged)
      })
    scheduleRefresh()
  }, [])

  const sampleData = !settings || usesSample(settings)
  const demoState: Health = settings && settings.demo !== 'off' ? settings.demo : 'healthy'
  const shown = useMemo(() => sample(demoState), [demoState])
  const snapshot = !settings ? null : sampleData ? shown : live

  const refresh = useCallback(async () => {
    if (!settings) return
    setRefreshing(true)
    try {
      if (usesSample(settings)) {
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
  }, [settings])

  // Ask when the connection changes, when the app comes back to the front, and every few seconds while it is open.
  useEffect(() => {
    if (!settings) return
    publishConnection(settings, usesSample(settings))
    if (usesSample(settings)) {
      setError('')
      return
    }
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
  }, [settings, refresh])

  // Sample snapshots go to the widgets from here. Server ones are handed over by sync().
  useEffect(() => {
    if (settings && sampleData) publishToWidgets(shown)
  }, [settings, sampleData, shown])

  const felt = useRef<Health | undefined>(undefined)
  useEffect(() => {
    if (!snapshot) return
    buzz(felt.current, snapshot.health)
    felt.current = snapshot.health
  }, [snapshot])

  const setDemo = useCallback((demo: Demo) => {
    early.current.demo = demo
    setSettings((s) => (s ? { ...s, demo } : s))
    setUpdatedAt(Date.now())
    saveDemo(demo)
  }, [])

  const connect = useCallback((c: Connection) => {
    const next = { serverUrl: c.serverUrl.trim(), token: c.token.trim() }
    const demo: Demo = next.serverUrl && next.token ? 'off' : 'healthy'
    early.current = { ...next, demo }
    // Another server's alerts and cursor mean nothing to this one.
    setLive(null)
    clearLast()
    setSettings({ ...next, demo })
    saveConnection(next)
    saveDemo(demo)
  }, [])

  const value = useMemo<Store>(() => ({
    snapshot, sampleData, demo: settings?.demo ?? 'healthy', setDemo,
    serverUrl: settings?.serverUrl ?? '', token: settings?.token ?? '', connect,
    refreshing, error, updatedAt, beat, refresh,
  }), [snapshot, sampleData, settings, setDemo, connect, refreshing, error, updatedAt, beat, refresh])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
