// The Settings form must always take a tap. These tests are what would have
// caught the fields that could not be typed in: nothing may sit above them, they
// must be editable, and a change of window width must not throw them away and
// build new ones (which drops the focus and the keyboard with it).
import { beforeEach, describe, expect, jest, test } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'

let mockWide = false
const mockStore = {
  demo: 'healthy', setDemo: jest.fn(), snapshot: null, sampleData: true, serverUrl: '', token: '',
  connect: jest.fn(), refreshing: false, error: '', updatedAt: 0, beat: 0, refresh: jest.fn(async () => {}),
}
let mockClipboard = ''

// The animation library needs its native half, which a test does not have. Its
// views are stood in for by the plain ones, so the tree is the one the app draws.
jest.mock('react-native-reanimated', () => {
  const { View, ScrollView } = require('react-native')
  const same = (v: unknown) => v
  return {
    __esModule: true,
    default: { View, ScrollView },
    cancelAnimation: () => {}, Easing: { out: same, in: same, inOut: same, quad: 0, cubic: 0 },
    useAnimatedScrollHandler: () => undefined, useAnimatedStyle: () => ({}), useSharedValue: (value: unknown) => ({ value }),
    withDelay: (_: number, v: unknown) => v, withRepeat: same, withSequence: same, withTiming: same,
  }
})
jest.mock('../src/ui/motion', () => ({ FADE: {}, SPRING: {}, rise: () => undefined, slide: () => undefined, tap: () => {}, tick: () => {}, useCalm: () => false }))
jest.mock('../src/ui/Backdrop', () => ({ Backdrop: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() } }))
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn(async () => mockClipboard) }))
jest.mock('../src/state', () => ({ useStore: () => mockStore }))
jest.mock('../src/background', () => ({ REFRESH_MINUTES: 15 }))
jest.mock('../src/notify', () => ({ allowNotifications: jest.fn(async () => true), raiseAlert: jest.fn(async () => true) }))
jest.mock('../src/ui/theme', () => ({ ...(jest.requireActual('../src/ui/theme') as object), useWide: () => mockWide }))

import { router as mockRouter } from 'expo-router'
import Settings from '../src/app/settings'

type Node = { type: unknown; props: Record<string, any>; parent: Node | null; children: (Node | string)[] }
const style = (n: Node) => StyleSheet.flatten(n.props.style) ?? {}
const passesTouches = (n: Node) => n.props.pointerEvents === 'none' || style(n).pointerEvents === 'none'

/** Every view drawn after `field` that could lie on top of it: a later sibling of the field or of any of its ancestors, taken out of the flow. */
function overlaysAbove(field: Node): Node[] {
  const out: Node[] = []
  for (let n: Node = field; n.parent; n = n.parent) {
    const kids = n.parent.children.filter((c): c is Node => typeof c !== 'string')
    for (const later of kids.slice(kids.indexOf(n) + 1)) {
      if (style(later).position === 'absolute' && !passesTouches(later)) out.push(later)
    }
  }
  return out
}

/** Why a tap on `field` would not reach it, or '' when it would. */
function blocked(field: Node): string {
  if (field.props.editable === false) return 'the field is not editable'
  if (field.props.readOnly) return 'the field is read-only'
  for (let n: Node | null = field; n; n = n.parent) {
    const pe = n.props.pointerEvents ?? style(n).pointerEvents
    if (pe === 'none' || (pe === 'box-only' && n !== field)) return `an ancestor has pointerEvents ${pe}`
    // A pressable round the field would take the tap for itself.
    if (n !== field && (n.props.onPress || n.props.onStartShouldSetResponder)) return 'the field is inside something pressable'
    if (style(n).display === 'none') return 'an ancestor is not displayed'
  }
  return overlaysAbove(field).length ? 'a view lies on top of the field' : ''
}

const field = (id: string) => screen.getByTestId(id) as unknown as Node

beforeEach(() => {
  mockWide = false
  mockClipboard = ''
  jest.clearAllMocks()
})

for (const wide of [false, true]) {
  describe(wide ? 'two columns (an unfolded phone, a tablet)' : 'one column (a phone)', () => {
    beforeEach(() => { mockWide = wide })

    test('both fields can be tapped: editable, nothing above them, nothing swallowing the tap', async () => {
      await render(<Settings />)
      for (const id of ['server-url', 'token']) {
        expect(blocked(field(id))).toBe('')
        expect(field(id).props.editable).toBe(true)
      }
    })

    test('typing reaches the fields', async () => {
      await render(<Settings />)
      await fireEvent.changeText(screen.getByTestId('server-url'), 'https://a.example')
      await fireEvent(screen.getByTestId('token'), 'focus')
      await fireEvent.changeText(screen.getByTestId('token'), 'tok-FAKE')
      expect(screen.getByTestId('server-url').props.value).toBe('https://a.example')
      expect(screen.getByTestId('token').props.value).toBe('tok-FAKE')
      // Out of the field, the token is dots.
      await fireEvent(screen.getByTestId('token'), 'blur')
      expect(screen.getByTestId('token').props.value).toBe('••••••••')
    })

    test('no capitals, corrections or suggestions in the address or the token, and paste by long press stays on', async () => {
      await render(<Settings />)
      for (const id of ['server-url', 'token']) {
        expect(field(id).props).toMatchObject({ autoCapitalize: 'none', autoCorrect: false, spellCheck: false, autoComplete: 'off', contextMenuHidden: false })
      }
      expect(field('server-url').props.keyboardType).toBe('url')
      // Not a system password field: iOS would take the form for a sign-in, cover the fields with its
      // password controls and offer to save the token. See the comment in settings.tsx.
      expect(field('token').props.secureTextEntry).toBeUndefined()
      expect(field('token').props.textContentType).toBe('none')
    })
  })
}

test('the check itself sees an overlay, a dead field and a wrapping pressable', () => {
  const tree = (over: Record<string, any>, input: Record<string, any> = {}, wrap: Record<string, any> = {}) => {
    const root: Node = { type: 'View', props: {}, parent: null, children: [] }
    const card: Node = { type: 'View', props: wrap, parent: root, children: [] }
    const f: Node = { type: 'TextInput', props: input, parent: card, children: [] }
    const layer: Node = { type: 'View', props: over, parent: root, children: [] }
    card.children.push(f); root.children.push(card, layer)
    return f
  }
  expect(blocked(tree({ style: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 } }))).toBe('a view lies on top of the field')
  expect(blocked(tree({ pointerEvents: 'none', style: { position: 'absolute' } }))).toBe('')
  expect(blocked(tree({}, { editable: false }))).toBe('the field is not editable')
  expect(blocked(tree({}, {}, { onPress: () => {} }))).toBe('the field is inside something pressable')
  expect(blocked(tree({}, {}, { pointerEvents: 'none' }))).toBe('an ancestor has pointerEvents none')
})

test('a change of width keeps the same fields, so the one being typed in keeps its focus', async () => {
  const view = await render(<Settings />)
  const first = { url: screen.getByTestId('server-url'), token: screen.getByTestId('token') }
  await fireEvent.changeText(first.url, 'https://a.example')
  for (const next of [true, false, true]) {
    mockWide = next
    await view.rerender(<Settings />)
    expect(screen.getByTestId('server-url')).toBe(first.url)
    expect(screen.getByTestId('token')).toBe(first.token)
    expect(screen.getByTestId('server-url').props.value).toBe('https://a.example')
  }
})

test('Paste puts the clipboard in the token field, without spaces or line ends', async () => {
  mockClipboard = '  ab12\ncd34 \n'
  await render(<Settings />)
  await act(async () => { await fireEvent.press(screen.getByTestId('paste-token')) })
  expect(screen.getByTestId('token').props.value).toBe('••••••••')
  await fireEvent(screen.getByTestId('token'), 'focus')
  expect(screen.getByTestId('token').props.value).toBe('ab12cd34')
  expect(mockRouter.push).not.toHaveBeenCalled()
})

test('Paste with a whole connect link asks on the Connect screen instead', async () => {
  mockClipboard = 'agenttraffic://connect?token=tok-FAKE&url=https%3A%2F%2Fa.example'
  await render(<Settings />)
  await act(async () => { await fireEvent.press(screen.getByTestId('paste-token')) })
  expect(mockRouter.push).toHaveBeenCalledWith('/connect?url=https%3A%2F%2Fa.example&token=tok-FAKE')
  expect(screen.getByTestId('token').props.value).toBe('')
  expect(mockStore.connect).not.toHaveBeenCalled()
})

test('Paste with an empty clipboard says so', async () => {
  await render(<Settings />)
  await act(async () => { await fireEvent.press(screen.getByTestId('paste-token')) })
  expect(screen.getByText('There is nothing to paste.')).toBeTruthy()
})

test('Scan QR code opens the scanner, and Connect sends what was typed', async () => {
  await render(<Settings />)
  await fireEvent.press(screen.getByTestId('scan-qr'))
  expect(mockRouter.push).toHaveBeenCalledWith('/scan')
  await fireEvent.changeText(screen.getByTestId('server-url'), 'https://a.example')
  await fireEvent(screen.getByTestId('token'), 'focus')
  await fireEvent.changeText(screen.getByTestId('token'), 'tok-FAKE')
  await fireEvent.press(screen.getByTestId('connect'))
  expect(mockStore.connect).toHaveBeenCalledWith({ serverUrl: 'https://a.example', token: 'tok-FAKE' })
})
