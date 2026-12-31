// The finance demo's way in and its controls: the Play button is offered when
// the figures are not a server's, the badge shows while it plays, and each
// control does what its label says.
import { beforeEach, describe, expect, jest, test } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react-native'
import { demoSnapshot, startClock, toggleClock } from '../src/shared/demo'
import { sample } from '../src/shared/sample'

const mockStore: Record<string, any> = {}
const reset = (over: Record<string, unknown> = {}) => {
  for (const k of Object.keys(mockStore)) delete mockStore[k]
  Object.assign(mockStore, {
    demo: 'healthy', setDemo: jest.fn(), snapshot: sample('healthy'), sampleData: true, serverUrl: '', token: '',
    connect: jest.fn(), refreshing: false, error: '', updatedAt: 0, beat: 0, refresh: jest.fn(async () => {}),
    story: null, playStory: jest.fn(), toggleStory: jest.fn(), restartStory: jest.fn(), setStorySpeed: jest.fn(), stopStory: jest.fn(),
    ...over,
  })
}
const story = (step: number, over: Record<string, unknown> = {}) => ({ step, steps: 10, paused: false, done: false, speed: 1, clock: toggleClock(startClock(1, 0), 0), ...over })

jest.mock('react-native-reanimated', () => {
  const { View, ScrollView, Text } = require('react-native')
  const same = (v: unknown) => v
  const entering: any = { duration: () => entering, reduceMotion: () => entering }
  return {
    __esModule: true,
    default: { View, ScrollView, Text },
    FadeIn: entering, ReduceMotion: { Never: 0 },
    cancelAnimation: () => {}, Easing: { out: same, in: same, inOut: same, quad: 0, cubic: 0 },
    useAnimatedScrollHandler: () => undefined, useAnimatedStyle: () => ({}), useSharedValue: (value: unknown) => ({ value }),
    withDelay: (_: number, v: unknown) => v, withRepeat: same, withSequence: same, withTiming: same,
  }
})
jest.mock('../src/ui/motion', () => ({ FADE: {}, SPRING: {}, rise: () => undefined, slide: () => undefined, tap: () => {}, tick: () => {}, useCalm: () => false }))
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

import { router as mockRouter } from 'expo-router'
import Status from '../src/app/index'
import Settings from '../src/app/settings'
import { DemoBar } from '../src/ui/DemoBar'

beforeEach(() => { reset(); jest.clearAllMocks() })

describe('Play finance demo', () => {
  test('is on the Status screen with sample data, and starts the story', async () => {
    await render(<Status />)
    await fireEvent.press(screen.getByTestId('play-demo'))
    expect(mockStore.playStory).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('demo-badge')).toBeNull()
  })

  test('is not offered over a server\'s real figures', async () => {
    reset({ sampleData: false, demo: 'off', serverUrl: 'https://t.example.com', token: 't', snapshot: { ...sample('healthy'), mode: 'live' } })
    await render(<Status />)
    expect(screen.queryByTestId('play-demo')).toBeNull()
  })

  test('gives way to the Demo badge while the story plays', async () => {
    reset({ story: story(5), snapshot: demoSnapshot(5) })
    await render(<Status />)
    expect(screen.queryByTestId('play-demo')).toBeNull()
    expect(screen.getByTestId('demo-badge')).toBeTruthy()
    expect(screen.getByText('Incident')).toBeTruthy()
    expect(screen.getByText(/Made-up data/)).toBeTruthy()
  })

  test('is in Settings, connected or not, and shows the Status screen', async () => {
    reset({ sampleData: false, demo: 'off', serverUrl: 'https://t.example.com', token: 't' })
    await render(<Settings />)
    await fireEvent.press(screen.getByTestId('settings-play-demo'))
    expect(mockStore.playStory).toHaveBeenCalledTimes(1)
    expect(mockRouter.replace).toHaveBeenCalledWith('/')
  })

  test('becomes Stop in Settings while the story plays', async () => {
    reset({ story: story(2), snapshot: demoSnapshot(2) })
    await render(<Settings />)
    expect(screen.queryByTestId('settings-play-demo')).toBeNull()
    await fireEvent.press(screen.getByTestId('settings-stop-demo'))
    expect(mockStore.stopStory).toHaveBeenCalledTimes(1)
  })
})

describe('the demo bar', () => {
  test('is absent when no demo is on', async () => {
    await render(<DemoBar />)
    expect(screen.queryByTestId('demo-bar')).toBeNull()
  })

  test('shows the badge, the step and its controls', async () => {
    reset({ story: story(5) })
    await render(<DemoBar />)
    expect(screen.getByTestId('demo-badge')).toBeTruthy()
    expect(screen.getByTestId('demo-step').props.children).toBe('Gateway bypassed')
    expect(screen.getByText(/Made-up data · Security/)).toBeTruthy()
    expect(screen.getByText(/6 of 10/)).toBeTruthy()

    await fireEvent.press(screen.getByTestId('demo-toggle'))
    expect(mockStore.toggleStory).toHaveBeenCalledTimes(1)
    await fireEvent.press(screen.getByTestId('demo-restart'))
    expect(mockStore.restartStory).toHaveBeenCalledTimes(1)
    await fireEvent.press(screen.getByTestId('demo-speed-2'))
    expect(mockStore.setStorySpeed).toHaveBeenCalledWith(2)
    await fireEvent.press(screen.getByTestId('demo-stop'))
    expect(mockStore.stopStory).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('demo-speed-1').props.accessibilityState).toEqual({ selected: true })
  })

  test('says Pause while playing, Play when paused and Play again at the end', async () => {
    reset({ story: story(3, { clock: startClock(1) }) })
    const view = await render(<DemoBar />)
    expect(screen.getByText('Pause')).toBeTruthy()
    reset({ story: story(3, { paused: true }) })
    await view.rerender(<DemoBar />)
    expect(screen.getByText('Play')).toBeTruthy()
    reset({ story: story(9, { paused: true, done: true }) })
    await view.rerender(<DemoBar />)
    expect(screen.getByText('Play again')).toBeTruthy()
    expect(screen.getByText('Demo finished')).toBeTruthy()
    await view.unmount()
  })
})
