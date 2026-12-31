// The animation library needs its native half, which a test does not have. Its
// views are stood in for by the plain ones, so the tree is the one the app
// draws, and every animation lands at once on its final value.
import { ScrollView, Text, View } from 'react-native'

const same = (v: unknown) => v
const entering: any = { duration: () => entering, reduceMotion: () => entering }

module.exports = {
  __esModule: true,
  default: { View, ScrollView, Text },
  FadeIn: entering, ReduceMotion: { Never: 0 },
  cancelAnimation: () => {}, Easing: { out: same, in: same, inOut: same, quad: 0, cubic: 0, linear: 0 },
  interpolateColor: () => 'transparent',
  useAnimatedScrollHandler: () => undefined, useAnimatedStyle: () => ({}), useSharedValue: (value: unknown) => ({ value }),
  useReducedMotion: () => false,
  withDelay: (_: number, v: unknown) => v, withRepeat: same, withSequence: same, withSpring: same, withTiming: same,
}
