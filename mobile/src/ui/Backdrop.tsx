import { LinearGradient } from 'expo-linear-gradient'
import { useEffect } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import Animated, { Easing, interpolateColor, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import type { Health } from '../shared/model'
import { tone } from '../shared/palette'
import { useTheme } from './theme'

const INDEX: Record<Health, number> = { healthy: 0, warning: 1, incident: 2 }
// Many thin layers, so the edge of each is too faint to see as a ring.
const LAYERS = Array.from({ length: 14 }, (_, i) => 1 - i * 0.066)
/** Where the two glows sit for each state, as fractions of the screen. They drift there once and stop. */
const SPOTS: Record<Health, [number, number, number, number]> = {
  healthy: [0.82, 0.06, 0.1, 0.62],
  warning: [0.7, 0.12, 0.2, 0.7],
  incident: [0.55, 0.1, 0.32, 0.76],
}

/** A soft round glow: rings of the same faint colour, since a phone has no cheap blur. */
function Glow({ size, x, y, color }: { size: number; x: number; y: number; color: ReturnType<typeof useAnimatedStyle> }) {
  const at = useSharedValue({ x, y })
  useEffect(() => {
    at.value = withTiming({ x, y }, { duration: 2400, easing: Easing.inOut(Easing.cubic) })
  }, [x, y, at])
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: at.value.x - size / 2 }, { translateY: at.value.y - size / 2 }] }))
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', width: size, height: size, alignItems: 'center', justifyContent: 'center' }, place]}>
      {LAYERS.map((f) => (
        <Animated.View key={f} style={[{ position: 'absolute', width: size * f, height: size * f, borderRadius: (size * f) / 2 }, color]} />
      ))}
    </Animated.View>
  )
}

/**
 * The canvas behind every screen: the web app's flat background with two faint
 * glows for the glass to sit on. One glow takes the colour of the current state
 * and both drift to a new place when the state changes. Nothing loops.
 */
export function Backdrop({ health }: { health?: Health }) {
  const p = useTheme()
  const { width, height } = useWindowDimensions()
  const k = useSharedValue(INDEX[health ?? 'healthy'])
  useEffect(() => {
    k.value = withTiming(INDEX[health ?? 'healthy'], { duration: 1400, reduceMotion: ReduceMotion.Never })
  }, [health, k])
  const a = p.dark ? 0.016 : 0.014
  const rgba = (hex: string, alpha: number) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${alpha})`
  const tints = (['healthy', 'warning', 'incident'] as Health[]).map((h) => rgba(tone(p, h).band, health ? a : 0))
  const state = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(k.value, [0, 1, 2], tints) }))
  const accentTint = rgba(p.accent, p.dark ? 0.011 : 0.009)
  const accent = useAnimatedStyle(() => ({ backgroundColor: accentTint }))
  const [x1, y1, x2, y2] = SPOTS[health ?? 'healthy']
  const size = Math.max(width, 420) * 1.05
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <LinearGradient
        colors={p.dark ? ['#20283a', '#17181c', p.canvas] : ['#e4ecfb', '#f1f2f8', p.canvas]}
        locations={[0, 0.45, 1]} start={{ x: 0, y: 0 }} end={{ x: 0.9, y: 0.75 }} style={StyleSheet.absoluteFill} />
      <Glow size={size} x={width * x1} y={height * y1} color={state} />
      <Glow size={size * 0.9} x={width * x2} y={height * y2} color={accent} />
    </View>
  )
}
