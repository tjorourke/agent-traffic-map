// The app's motion, in one place. Everything here gives way to Reduce Motion:
// movement becomes a short fade, and nothing pulses or flows.
import * as Haptics from 'expo-haptics'
import { Easing, ReduceMotion, useReducedMotion } from 'react-native-reanimated'

export const useCalm = useReducedMotion

export const SPRING = { damping: 15, stiffness: 170, mass: 0.9 } as const
/** A fade is not motion, so it runs even with Reduce Motion on. */
export const FADE = { duration: 240, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.Never } as const

export const tick = () => { Haptics.selectionAsync().catch(() => {}) }
export const tap = () => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}) }
