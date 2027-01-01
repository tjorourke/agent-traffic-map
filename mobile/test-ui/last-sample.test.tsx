import { beforeEach, expect, jest, test } from '@jest/globals'

const mockData = new Map<string, string>()
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    multiGet: async (keys: string[]) => keys.map((k) => [k, mockData.get(k) ?? null]),
    multiSet: async (pairs: [string, string][]) => { for (const [k, v] of pairs) mockData.set(k, v) },
    setItem: async (k: string, v: string) => { mockData.set(k, v) },
  },
}))
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => 't' }))

import { loadSettings, saveDemo } from '../src/storage'

beforeEach(() => {
  mockData.clear()
  mockData.set('server-url', 'https://t.example.com')
})

test('the last sample state survives switching to the server and reloading', async () => {
  await saveDemo('incident')
  await saveDemo('off', (await loadSettings()).lastSample)
  expect(await loadSettings()).toMatchObject({ demo: 'off', lastSample: 'incident' })
})

test('an existing installation remembers its current sample, or defaults to Warning', async () => {
  mockData.set('demo-state', 'warning')
  expect((await loadSettings()).lastSample).toBe('warning')
  mockData.set('demo-state', 'healthy')
  expect((await loadSettings()).lastSample).toBe('healthy')
  mockData.set('demo-state', 'off')
  expect((await loadSettings()).lastSample).toBe('warning')
})
