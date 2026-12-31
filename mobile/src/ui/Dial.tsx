import { useEffect } from 'react'
import { Text, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated'
import { pressureTone } from '../shared/model'
import { tone } from '../shared/palette'
import { FADE } from './motion'
import { font, useTheme } from './theme'

/** The dial sweeps 240 degrees, open at the bottom, like the web app's Worker pool card. */
const SWEEP = 240

function Tick({ i, n, lit, size, color, track }: { i: number; n: number; lit: boolean; size: number; color: string; track: string }) {
  const on = useSharedValue(0)
  useEffect(() => {
    // Lights up round the dial in turn. It is a fade, so it also runs with Reduce Motion on.
    on.value = withDelay(lit ? i * 12 : 0, withTiming(lit ? 1 : 0, FADE))
  }, [lit, i, on])
  const glow = useAnimatedStyle(() => ({ opacity: on.value }))
  const angle = -SWEEP / 2 + (i / (n - 1)) * SWEEP
  const w = Math.max(2, size * 0.028)
  const h = size * 0.13
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: size / 2 - w / 2, top: 0, width: w, height: size, transform: [{ rotate: `${angle}deg` }] }}>
      <View style={{ width: w, height: h, borderRadius: w / 2, backgroundColor: track }} />
      <Animated.View style={[{ position: 'absolute', top: 0, width: w, height: h, borderRadius: w / 2, backgroundColor: color }, glow]} />
    </View>
  )
}

/**
 * A round gauge of how full the worker pool is: ticks round an arc, lit up to
 * the share of slots in use. Green, then amber from 75% and red from 90%, the
 * web dial's thresholds. Children sit in the middle; without any, it shows the
 * percentage.
 */
export function Dial({ pressure, size, children }: { pressure: number; size: number; children?: React.ReactNode }) {
  const p = useTheme()
  const k = Math.min(Math.max(pressure, 0), 1)
  const n = size >= 140 ? 41 : 21
  const lit = k === 0 ? 0 : Math.max(1, Math.round(k * n))
  const color = k >= 0.75 ? tone(p, pressureTone(k)).band : p.accent
  const percent = Math.round(k * 100)
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={`Worker pool ${percent}% full`} style={{ width: size, height: size * 0.86 }}>
      {Array.from({ length: n }, (_, i) => <Tick key={i} i={i} n={n} lit={i < lit} size={size} color={color} track={p.dark ? '#3b3f46' : '#dde1e7'} />)}
      <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: size, alignItems: 'center', justifyContent: 'center' }}>
        {children ?? <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: size * 0.25, color: p.ink, fontVariant: ['tabular-nums'] }}>{percent}%</Text>}
      </View>
    </View>
  )
}
