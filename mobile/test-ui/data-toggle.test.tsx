// The Status screen's Live / Sample switch and its position beside the title.
import { beforeEach, expect, jest, test } from '@jest/globals'
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react-native'
import { demoSnapshot, startClock } from '../src/shared/demo'
import { sample } from '../src/shared/sample'
import type { Health } from '../src/shared/model'
import type { Demo } from '../src/storage'

let mockStore: Record<string, any> = {}
jest.mock('react-native-reanimated', () => require('./support/reanimated'))
jest.mock('../src/ui/motion', () => ({ FADE: {}, SPRING: {}, tap: () => {}, tick: () => {}, useCalm: () => false }))
jest.mock('../src/ui/Backdrop', () => ({ Backdrop: () => null }))
jest.mock('../src/ui/StateRing', () => ({ StateRing: () => null, StateBand: () => null }))
jest.mock('../src/ui/TrafficLane', () => ({ TrafficLane: () => null }))
jest.mock('../src/ui/AlertRow', () => ({ AlertRow: () => null }))
jest.mock('../src/ui/RollingNumber', () => {
  const { Text } = require('react-native')
  return { RollingNumber: ({ value }: { value: number }) => <Text>{value}</Text> }
})
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() } }))
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn(async () => '') }))
jest.mock('../src/state', () => ({ useStore: () => mockStore }))
jest.mock('../src/background', () => ({ REFRESH_MINUTES: 15 }))
jest.mock('../src/notify', () => ({ allowNotifications: jest.fn(async () => true), raiseAlert: jest.fn(async () => true) }))


import Status from '../src/app/index'
import Settings from '../src/app/settings'

const changes: Demo[] = []
let initial: { demo: Demo; last: Health; connected: boolean; story: boolean; waiting: boolean }
function Harness({ settings = false }: { settings?: boolean }) {
  const [demo, setDemo] = useState<Demo>(initial.demo)
  const [last, setLast] = useState<Health>(initial.last)
  const [story, setStory] = useState(initial.story)
  const sampleData = story || !initial.connected || demo !== 'off'
  mockStore = {
    demo, lastSample: last, sampleData,
    setDemo: (d: Demo) => { changes.push(d); setStory(false); setDemo(d); if (d !== 'off') setLast(d) },
    snapshot: story ? demoSnapshot(3) : sampleData ? sample(demo === 'off' ? 'healthy' : demo) : initial.waiting ? null : { ...sample('healthy'), mode: 'live' },
    serverUrl: initial.connected ? 'https://t.example.com' : '', token: initial.connected ? 't' : '',
    connect: jest.fn(), refreshing: false, error: '', updatedAt: 0, beat: 0, refresh: jest.fn(async () => {}),
    story: story ? { step: 3, steps: 10, paused: false, done: false, speed: 1, clock: startClock(1, 0) } : null,
    playStory: jest.fn(), toggleStory: jest.fn(), restartStory: jest.fn(), setStorySpeed: jest.fn(), stopStory: jest.fn(),
  }
  return settings ? <><Status /><Settings /></> : <Status />
}
const selected = (id: string) => screen.getByTestId(id).props.accessibilityState.selected

beforeEach(() => {
  changes.length = 0
  initial = { demo: 'warning', last: 'warning', connected: true, story: false, waiting: false }
})

test('the switch sits beside the Status title, away from the system status indicator', async () => {
  await render(<Harness />)
  const title = screen.getByTestId('title-with-action')
  expect(within(title).getByText('Status')).toBeTruthy()
  expect(within(title).getByTestId('data-toggle')).toBeTruthy()
  expect(selected('data-sample')).toBe(true)
})

for (const state of ['healthy', 'warning', 'incident'] as const) {
  test('switching to Live and back restores ' + state, async () => {
    initial.demo = state
    initial.last = state
    await render(<Harness />)
    await fireEvent.press(screen.getByTestId('data-live'))
    expect(changes).toEqual(['off'])
    expect(selected('data-live')).toBe(true)
    await fireEvent.press(screen.getByTestId('data-sample'))
    expect(changes).toEqual(['off', state])
    expect(selected('data-sample')).toBe(true)
  })
}

test('the switch and Settings show and change the same selection', async () => {
  await render(<Harness settings />)
  await fireEvent.press(screen.getByRole('button', { name: 'Incident' }))
  expect(selected('data-sample')).toBe(true)
  await fireEvent.press(screen.getByTestId('data-live'))
  expect(screen.getByRole('button', { name: 'Server' }).props.accessibilityState.selected).toBe(true)
  await fireEvent.press(screen.getByTestId('data-sample'))
  expect(changes[changes.length - 1]).toBe('incident')
  expect(screen.getByRole('button', { name: 'Incident' }).props.accessibilityState.selected).toBe(true)
})

test('Live stops the finance demo', async () => {
  initial.story = true
  await render(<Harness />)
  expect(screen.getByTestId('demo-badge')).toBeTruthy()
  await fireEvent.press(screen.getByTestId('data-live'))
  expect(changes).toEqual(['off'])
  expect(screen.queryByTestId('demo-badge')).toBeNull()
  expect(selected('data-live')).toBe(true)
})

test('Live is disabled without a server', async () => {
  initial.connected = false
  await render(<Harness />)
  expect(screen.getByTestId('data-live').props.accessibilityState.disabled).toBe(true)
  await fireEvent.press(screen.getByTestId('data-live'))
  expect(changes).toEqual([])
  expect(selected('data-sample')).toBe(true)
})

test('can switch back to Sample while the server has not answered', async () => {
  initial.demo = 'off'
  initial.waiting = true
  await render(<Harness />)
  await fireEvent.press(screen.getByTestId('data-sample'))
  expect(changes).toEqual(['warning'])
})

test('Settings names kagent Traffic Map', async () => {
  await render(<Harness settings />)
  expect(screen.getByText(/The address of your kagent Traffic Map web app/)).toBeTruthy()
  expect(screen.queryByText(/Agent Traffic Map/)).toBeNull()
})
