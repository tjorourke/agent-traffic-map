// The header, the tab bar and the two tabs added with them: Agents and Workers.
// They are drawn from the sample data and from the finance demo, so these also
// check that both fill the new tabs.
import { beforeEach, describe, expect, jest, test } from '@jest/globals'
import { fireEvent, render, screen, within } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { DEMO_STEPS, demoSnapshot } from '../src/shared/demo'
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
jest.mock('../src/approvals-state', () => ({ useApprovals: () => ({ gate: 'sample', pending: [], reconnects: [] }) }))
jest.mock('../src/ui/theme', () => ({ ...(jest.requireActual('../src/ui/theme') as object), useWide: () => mockWide }))

import { router as mockRouter } from 'expo-router'
import AgentScreen from '../src/app/agent/[id]'
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
import Agents from '../src/app/agents'
import { AgentFilterProvider } from '../src/agent-filters'
import AsyncStorage from '@react-native-async-storage/async-storage'
import AlertScreen from '../src/app/alert/[id]'
import Status from '../src/app/index'
import Workers from '../src/app/workers'
import { Header } from '../src/ui/Header'
import { TabBar } from '../src/ui/TabBar'

const flat = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style) as Record<string, number>

beforeEach(() => { reset(); jest.clearAllMocks(); mockWide = false; mockPath = '/'; mockInsets = { top: 0, bottom: 0, left: 0, right: 0 } })
beforeEach(async () => { await AsyncStorage.clear() })

describe('the header and the tab bar', () => {
  test('the header names the app and its cog opens Settings', async () => {
    await render(<Header />)
    expect(screen.getByTestId('app-title').props.children).toBe('kagent Traffic')
    await fireEvent.press(screen.getByTestId('open-settings'))
    expect(mockRouter.navigate).toHaveBeenCalledWith('/settings')
  })

  test('in Settings the cog is lit and goes back to Status', async () => {
    mockPath = '/settings'
    await render(<Header />)
    expect(screen.getByTestId('open-settings').props.accessibilityState.selected).toBe(true)
    await fireEvent.press(screen.getByTestId('open-settings'))
    expect(mockRouter.replace).toHaveBeenCalledWith('/')
  })

  test('the tabs are Status, Alerts, Agents and Workers, and Settings is not one of them', async () => {
    await render(<TabBar />)
    for (const t of ['status', 'alerts', 'agents', 'workers']) expect(screen.getByTestId(`tab-${t}`)).toBeTruthy()
    expect(screen.queryByTestId('tab-settings')).toBeNull()
    await fireEvent.press(screen.getByTestId('tab-workers'))
    expect(mockRouter.replace).toHaveBeenCalledWith('/workers')
  })

  test('an agent opened from the list keeps the Agents tab lit', async () => {
    mockPath = '/agent/risk%2Fcredit-analyst'
    await render(<TabBar />)
    expect(screen.getByTestId('tab-agents').props.accessibilityState.selected).toBe(true)
  })
})

describe('Agents', () => {
  test('lists every sample agent under its kagent instance with its namespace', async () => {
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
for (const a of mockStore.snapshot.fleet.agents) {
      const header = screen.getByTestId('instance-' + a.kagentInstance)
      expect(within(header).getByText(a.namespace)).toBeTruthy()
    }
    for (const a of mockStore.snapshot.fleet.agents) expect(screen.getByTestId(a.kagentInstance === 'cluster-b' && a.name === 'invoice-triage' ? `agent-${a.name}@cluster-b` : `agent-${a.name}`)).toBeTruthy()
    expect(mockStore.snapshot.fleet.agents.length).toBe(mockStore.snapshot.counts.agents)
  })

  test('lists every agent under its namespace when no kagent instance is recorded', async () => {
    const original = sample('healthy')
    const agents = original.fleet!.agents.filter(a => !(a.kagentInstance === 'cluster-b' && a.name === 'invoice-triage')).map(({ kagentInstance, ...a }) => a)
    reset({ snapshot: { ...original, counts: { ...original.counts, agents: agents.length }, fleet: { ...original.fleet!, agents } } })
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
    expect(within(screen.getByTestId('agents-ns-payments')).getByText('payments')).toBeTruthy()
    expect(screen.getAllByText('payments')).toHaveLength(2)
    expect(within(screen.getByTestId('agents-ns-risk')).getByText('risk')).toBeTruthy()
    expect(screen.getAllByText('risk')).toHaveLength(2)
    expect(within(screen.getByTestId('agents-ns-support')).getByText('support')).toBeTruthy()
    expect(screen.getAllByText('support')).toHaveLength(2)
    for (const a of mockStore.snapshot.fleet.agents) expect(screen.getByTestId(a.kagentInstance === 'cluster-b' && a.name === 'invoice-triage' ? `agent-${a.name}@cluster-b` : `agent-${a.name}`)).toBeTruthy()
    expect(mockStore.snapshot.fleet.agents.length).toBe(mockStore.snapshot.counts.agents)
  })

  test('search and the state filters narrow the list', async () => {
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
    await fireEvent.changeText(screen.getByTestId('agents-search'), 'credit')
    expect(screen.getByTestId('agent-credit-analyst')).toBeTruthy()
    expect(screen.queryByTestId('agent-ticket-router')).toBeNull()
    await fireEvent.changeText(screen.getByTestId('agents-search'), '')
    await fireEvent.press(screen.getByTestId('agents-filter-bypass'))
    expect(screen.getByTestId('agent-credit-analyst')).toBeTruthy()
    expect(screen.queryByTestId('agent-ticket-router')).toBeNull()
    await fireEvent.changeText(screen.getByTestId('agents-search'), 'no such agent')
    expect(screen.getByTestId('agents-none')).toBeTruthy()
  })

  test('a tap opens the agent, whose screen shows its counts and recent events', async () => {
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
    await fireEvent.press(screen.getByTestId('agent-credit-analyst'))
    expect(mockRouter.push).toHaveBeenCalledWith('/agent/risk%2Fcredit-analyst')
    await screen.unmount()
    await render(<AgentScreen />)
    expect(screen.getByTestId('agent-detail')).toBeTruthy()
    expect(screen.getByText('Recent events')).toBeTruthy()
    expect(screen.getByText('Gateway bypass')).toBeTruthy()
    await fireEvent.press(screen.getByTestId('back'))
    expect(mockRouter.replace).toHaveBeenCalledWith('/agents')
  })

  test('the filter chips filter by egress and clear all', async () => {
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
    await fireEvent.press(screen.getByTestId('agents-filter-egress-den'))
    expect(screen.getByTestId('agent-fraud-screener')).toBeTruthy()
    expect(screen.queryByTestId('agent-invoice-triage')).toBeNull()
    await fireEvent.press(screen.getByTestId('agents-clear-filters'))
    expect(screen.getByTestId('agent-invoice-triage')).toBeTruthy()
  })
  test('says so when the server sends no agents', async () => {
    reset({ snapshot: { ...sample('healthy'), fleet: undefined } })
    await render(<AgentFilterProvider><Agents /></AgentFilterProvider>)
    expect(screen.getByTestId('no-fleet')).toBeTruthy()
    await screen.unmount()
    await render(<AgentFilterProvider><Workers /></AgentFilterProvider>)
    expect(screen.getByTestId('no-fleet')).toBeTruthy()
  })
})

describe('Workers', () => {
  test('shows the dial, each pool and every agent', async () => {
    await render(<AgentFilterProvider><Workers /></AgentFilterProvider>)
    expect(screen.getByTestId('pool-dial')).toBeTruthy()
    expect(screen.getByTestId('pool-payments/general')).toBeTruthy()
    expect(screen.getByTestId('pool-support/general')).toBeTruthy()
    for (const a of mockStore.snapshot.fleet.agents) expect(screen.getByTestId(a.kagentInstance === 'cluster-b' && a.name === 'invoice-triage' ? `agent-${a.name}@cluster-b` : `agent-${a.name}`)).toBeTruthy()
  })

  test('Status has a pool summary that opens Workers', async () => {
    await render(<Status />)
    await fireEvent.press(screen.getByTestId('pool-summary'))
    expect(mockRouter.replace).toHaveBeenCalledWith('/workers')
  })

  test('the finance demo fills the pool, then frees it', async () => {
    const free = async (step: string) => {
      reset({ snapshot: demoSnapshot(DEMO_STEPS.findIndex((s) => s.id === step)) })
      await render(<AgentFilterProvider><Workers /></AgentFilterProvider>)
      const text = [screen.getByTestId('pool-free').props.children].flat().join('')
      await screen.unmount()
      return text
    }
    expect(await free('healthy')).toBe('3 free')
    expect(await free('bypass')).toBe('0 free · nearly full')
    expect(await free('recovered')).toBe('2 free')
  })
})

describe('the strip a folded iPhone Duo keeps at the right', () => {
  test('cards reach under it and their content stays clear of it', async () => {
    mockInsets = { top: 0, bottom: 20, left: 0, right: 84 }
    await render(<AgentFilterProvider><Workers /></AgentFilterProvider>)
    // The scroll content keeps text and controls out of the strip.
    expect(screen.getByTestId('screen-scroll').props.contentContainerStyle.paddingRight).toBe(84)
    // A card's background runs back out to the usual 16pt gutter, and its own padding grows by as much.
    const card = flat('pool-payments/general')
    expect(card.marginRight).toBe(-(84 - 16))
    expect(card.paddingRight).toBe(16 + 84 - 16)
  })

  test('with no strip a card is left alone', async () => {
    await render(<AgentFilterProvider><Workers /></AgentFilterProvider>)
    expect(flat('pool-payments/general').marginRight).toBeUndefined()
  })

  test('the alert screen has a padded Back button on the left and room below its last line', async () => {
    mockInsets = { top: 0, bottom: 20, left: 0, right: 84 }
    await render(<AlertScreen />)
    const back = flat('back')
    expect(back.alignSelf).toBe('flex-start')
    expect(back.paddingLeft).toBeGreaterThanOrEqual(10)
    expect(back.paddingRight).toBeGreaterThanOrEqual(10)
    expect(back.minHeight).toBeGreaterThanOrEqual(40)
    expect(screen.getByTestId('screen-scroll').props.contentContainerStyle.paddingBottom).toBeGreaterThanOrEqual(32)
  })
})
