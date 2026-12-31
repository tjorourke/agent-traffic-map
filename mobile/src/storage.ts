// Everything the app keeps on the phone, in one place. The token lives in the
// Keychain (iOS) or the Keystore-backed store (Android); the rest is plain.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import type { Connection } from './shared/client'
import type { Health, Snapshot } from './shared/model'
import type { Seen } from './shared/rules'
import { STATES } from './shared/sample'

/** Sample data instead of the server: off, or one of the three sample states. */
export type Demo = 'off' | Health

const K = { url: 'server-url', token: 'api-token', demo: 'demo-state', seen: 'seen', last: 'last-snapshot' }

export interface Settings extends Connection {
  demo: Demo
}

/** With no server entered the app shows sample data, which is also what App Review sees. */
export const usesSample = (s: Settings): boolean => s.demo !== 'off' || !s.serverUrl.trim() || !s.token.trim()

export async function loadSettings(): Promise<Settings> {
  const [[, url], [, demo]] = await AsyncStorage.multiGet([K.url, K.demo])
  const token = await SecureStore.getItemAsync(K.token).catch(() => null)
  return {
    serverUrl: url ?? '',
    token: token ?? '',
    demo: demo === 'off' || STATES.includes(demo as Health) ? (demo as Demo) : url && token ? 'off' : 'healthy',
  }
}

export const saveDemo = (d: Demo) => AsyncStorage.setItem(K.demo, d)

export async function saveConnection(c: Connection) {
  await AsyncStorage.setItem(K.url, c.serverUrl.trim())
  if (c.token.trim()) await SecureStore.setItemAsync(K.token, c.token.trim())
  else await SecureStore.deleteItemAsync(K.token).catch(() => {})
}

const json = async <T>(key: string): Promise<T | null> => {
  try {
    const v = await AsyncStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : null
  } catch {
    return null
  }
}

export const loadSeen = () => json<Seen>(K.seen)
export const saveSeen = (s: Seen) => AsyncStorage.setItem(K.seen, JSON.stringify(s))
/** The last reply from the server, so the app and widgets have something true to show while offline. */
export const loadLast = () => json<Snapshot>(K.last)
export const saveLast = (s: Snapshot) => AsyncStorage.setItem(K.last, JSON.stringify(s))
export const clearLast = () => AsyncStorage.multiRemove([K.last, K.seen])
