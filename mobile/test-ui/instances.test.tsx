// Both simulated modes show the two kagent instances and their agents.
// check that both fill the new tabs.
import { beforeEach, describe, expect, jest, test } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react-native'
import { within } from '@testing-library/react-native'
import { demoSnapshot } from '../src/shared/demo'
import { sample } from '../src/shared/sample'

let mockWide = false
let mockPath = '/'
let mockInsets = { top: 0, bottom: 0, left: 0, right: 0 }
const mockStore: Record<string, any> = {}
const reset = (over: Record<string, unknown> = {}) => {
  for (const k of Object.keys(mockStore)) delete mockStore[k]
  Object.assign(mockStore, {
    demo: 'healthy', setDemo: jest.fn(), snapshot: sample('incident'), sampleData: true, serverUrl: '', token: '',
    connect: jest.fn(), refreshing: false, error: '', updatedAt: 0, beat: 0, refresh: jest.fn(async () => {}),
    story: null, playStory: jest.fn(), toggleStory: jest.fn(), restartStory: jest.fn(), setStorySpeed: jest.fn(), stopStory: jest.fn(),
    ...over,
  })
}

jest.mock('react-native-reanimated', () => require('./support/reanimated'))
jest.mock('../src/ui/motion', () => ({ FADE: {}, SPRING: {}, tap: () => {}, tick: () => {}, useCalm: () => false }))
jest.mock('../src/ui/Backdrop', () => ({ Backdrop: () => null }))
jest.mock('../src/ui/StateRing', () => ({ StateRing: () => null, StateBand: () => null }))
jest.mock('../src/ui/TrafficLane', () => ({ TrafficLane: () => null }))
jest.mock('../src/ui/RollingNumber', () => {
  const { Text } = require('react-native')
  return { RollingNumber: ({ value }: { value: number }) => <Text>{value}</Text> }
})
jest.mock('expo-blur', () => ({ BlurView: () => null }))
jest.mock('expo-symbols', () => ({ SymbolView: () => null }))
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({ __esModule: true, default: ({ children }: { children: unknown }) => children }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => mockInsets }))
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), navigate: jest.fn() },
  usePathname: () => mockPath,
  useLocalSearchParams: () => ({ id: 'risk/credit-analyst' }),
}))
jest.mock('../src/state', () => ({ useStore: () => mockStore }))
jest.mock('../src/ui/theme', () => ({ ...(jest.requireActual('../src/ui/theme') as object), useWide: () => mockWide }))

import { router as mockRouter } from 'expo-router'
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
import Agents from '../src/app/agents'
import { AgentFilterProvider } from '../src/agent-filters'
import AsyncStorage from '@react-native-async-storage/async-storage'
import Status from '../src/app/index'

beforeEach(() => { reset(); jest.clearAllMocks(); mockWide = false })
beforeEach(async () => { await AsyncStorage.clear() })

describe.each([
  ['finance demo', () => demoSnapshot(0)],
  ['sample data', () => sample('healthy')],
])('%s with two kagent instances', (_name, make) => {
  test('Status lists both instances and the name clash', async () => {
    const snapshot = make()
    reset({ snapshot })
    await render(<Status />)
    for (const instance of ['cluster-a', 'cluster-b']) {
      const group = within(screen.getByTestId('instance-summary-' + instance))
      expect(group.getByText(instance)).toBeTruthy()
      expect(group.getByText('name clash')).toBeTruthy()
      const agents = snapshot.fleet!.agents.filter(a => a.kagentInstance === instance)
      expect(agents.length).toBeGreaterThan(0)
      expect(group.getByText(agents.map(a => a.name).join(', '))).toBeTruthy()
    }
  })

  test('Agents groups each agent under its own instance and opens the right duplicate', async () => {
    reset({ snapshot: make() })
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
    for (const [instance, names] of Object.entries({
      'cluster-a': ['invoice-triage', 'refund-assistant', 'credit-analyst'],
      'cluster-b': ['fraud-screener', 'ticket-router', 'invoice-triage'],
    })) {
      const header = screen.getByTestId('instance-' + instance)
      expect(within(header).getByText(instance)).toBeTruthy()
      expect(within(header).getByText('name clash')).toBeTruthy()
      const group = screen.getByTestId('instance-group-' + instance)
      const rendered = within(group)
      for (const name of names) expect(rendered.getAllByText(name).length).toBeGreaterThan(0)
      const other = instance === 'cluster-a' ? 'fraud-screener' : 'refund-assistant'
      expect(rendered.queryByText(other)).toBeNull()
    }
    const b = within(screen.getByTestId('instance-group-cluster-b'))
    await fireEvent.press(b.getByText('invoice-triage'))
    expect(mockRouter.push).toHaveBeenCalledWith('/agent/payments%2Finvoice-triage%40cluster-b')
  })
})
