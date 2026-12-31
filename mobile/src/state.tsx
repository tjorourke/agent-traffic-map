import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Health, Snapshot } from './shared/model'
import { sample, STATES } from './shared/sample'
import { publishToWidgets } from './widgets/publish'

// Mockup stage: the snapshot is always one of the three samples. The server URL
// and token are stored for real, but nothing is fetched with them yet.

interface Store {
  state: Health
  setState: (s: Health) => void
  snapshot: Snapshot
  serverUrl: string
  setServerUrl: (s: string) => void
  token: string
  setToken: (s: string) => void
}

const Ctx = createContext<Store | null>(null)
const STATE_KEY = 'mock-state'
const URL_KEY = 'server-url'
const TOKEN_KEY = 'api-token'

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, set] = useState<Health>('healthy')
  const chosen = useRef(false)
  const [serverUrl, setUrl] = useState('')
  const [token, setTok] = useState('')

  useEffect(() => {
    AsyncStorage.multiGet([STATE_KEY, URL_KEY]).then(([[, s], [, u]]) => {
      if (s && STATES.includes(s as Health) && !chosen.current) set(s as Health)
      if (u) setUrl(u)
    })
    SecureStore.getItemAsync(TOKEN_KEY).then((t) => t && setTok(t)).catch(() => {})
  }, [])

  const snapshot = useMemo(() => sample(state), [state])
  useEffect(() => { publishToWidgets(snapshot) }, [snapshot])

  const setState = useCallback((s: Health) => { chosen.current = true; set(s); AsyncStorage.setItem(STATE_KEY, s) }, [])
  const setServerUrl = useCallback((u: string) => { setUrl(u); AsyncStorage.setItem(URL_KEY, u) }, [])
  const setToken = useCallback((t: string) => { setTok(t); SecureStore.setItemAsync(TOKEN_KEY, t).catch(() => {}) }, [])

  const value = useMemo(
    () => ({ state, setState, snapshot, serverUrl, setServerUrl, token, setToken }),
    [state, setState, snapshot, serverUrl, setServerUrl, token, setToken],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
