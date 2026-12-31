import { SymbolView } from 'expo-symbols'
import { useEffect } from 'react'
import { Platform, Text, View } from 'react-native'
import Animated, {
  cancelAnimation, Easing, FadeIn, interpolateColor, ReduceMotion, useAnimatedStyle, useSharedValue,
  withRepeat, withSequence, withSpring, withTiming, ZoomIn,
} from 'react-native-reanimated'
import type { Health } from '../shared/model'
import { tone } from '../shared/palette'
import { FADE, useCalm } from './motion'
import { font, useTheme } from './theme'

const INDEX: Record<Health, number> = { healthy: 0, warning: 1, incident: 2 }
const GLYPH: Record<Health, string> = { healthy: '✓', warning: '!', incident: '✕' }
const SF = { healthy: 'checkmark', warning: 'exclamationmark', incident: 'xmark' } as const
/** How many times the ring pulses for a problem before it rests. Only the healthy glow runs on. */
const PULSES = { warning: 5, incident: 9 }

/**
 * The state mark with a ring around it. Healthy breathes slowly for as long as
 * it is on screen. A warning pulses amber and an incident pulses red, harder,
 * a few times whenever `beat` changes, then holds still. The colour morphs
 * between states, and the mark is a tick, a bang or a cross so colour is never
 * the only cue.
 */
export function StateRing({ health, size = 56, beat = 0 }: { health: Health; size?: number; beat?: number | string }) {
  const p = useTheme()
  const calm = useCalm()
  const k = useSharedValue(INDEX[health])
  const pulse = useSharedValue(0)
  const pop = useSharedValue(1)
  const colors = [tone(p, 'healthy').band, tone(p, 'warning').band, tone(p, 'incident').band]

  useEffect(() => {
    k.value = withTiming(INDEX[health], { duration: 650, reduceMotion: ReduceMotion.Never })
    if (!calm) pop.value = withSequence(withTiming(0.8, { duration: 110 }), withSpring(1, { damping: 7, stiffness: 230 }))
  }, [health, calm, k, pop])

  useEffect(() => {
    cancelAnimation(pulse)
    pulse.value = 0
    if (calm) return
    pulse.value = health === 'healthy'
      ? withRepeat(withTiming(1, { duration: 4200, easing: Easing.inOut(Easing.sin) }), -1, true)
      : withRepeat(withTiming(1, { duration: health === 'incident' ? 1050 : 1700, easing: Easing.out(Easing.cubic) }), PULSES[health], false)
    return () => cancelAnimation(pulse)
  }, [health, beat, calm, pulse])

  const core = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(k.value, [0, 1, 2], colors), transform: [{ scale: pop.value }] }))
  const rest = useAnimatedStyle(() => ({ borderColor: interpolateColor(k.value, [0, 1, 2], colors) }))
  // Two rings half a beat apart. The second only shows for an incident, which is what makes it read as harder.
  const a = useAnimatedStyle(() => {
    const backgroundColor = interpolateColor(k.value, [0, 1, 2], colors)
    // Breathing: a soft disc that swells and fades, never gone.
    if (k.value < 0.5) return { backgroundColor, opacity: 0.3 - 0.18 * pulse.value, transform: [{ scale: 1.1 + 0.2 * pulse.value }] }
    const strong = k.value > 1.5
    const t = pulse.value
    return { backgroundColor, opacity: t > 0 && t < 1 ? (1 - t) * (strong ? 0.5 : 0.36) : 0, transform: [{ scale: 1 + t * (strong ? 1.15 : 0.8) }] }
  })
  const b = useAnimatedStyle(() => {
    const backgroundColor = interpolateColor(k.value, [0, 1, 2], colors)
    const t = (pulse.value + 0.5) % 1
    const on = k.value > 1.5 && pulse.value > 0 && pulse.value < 1
    return { backgroundColor, opacity: on ? (1 - t) * 0.5 : 0, transform: [{ scale: 1 + t * 1.15 }] }
  })

  const disc = { position: 'absolute', width: size, height: size, borderRadius: size / 2 } as const
  const ink = p.dark ? '#141517' : '#ffffff'
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessibilityRole="image" accessibilityLabel={health}>
      <Animated.View style={[disc, a]} />
      <Animated.View style={[disc, b]} />
      <Animated.View style={[disc, { borderWidth: 2, opacity: 0.32, transform: [{ scale: 1.2 }] }, rest]} />
      <Animated.View style={[disc, { alignItems: 'center', justifyContent: 'center' }, core]}>
        <Animated.View key={health} entering={calm ? FadeIn.duration(FADE.duration).reduceMotion(ReduceMotion.Never) : ZoomIn.springify().damping(9).stiffness(200)}>
          {Platform.OS === 'ios' ? (
            <SymbolView name={SF[health]} size={size * 0.46} weight="bold" tintColor={ink}
              animationSpec={calm ? undefined : { effect: { type: 'bounce' }, repeating: false }} />
          ) : (
            <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: size * 0.56, lineHeight: size * 0.72, color: ink }}>{GLYPH[health]}</Text>
          )}
        </Animated.View>
      </Animated.View>
    </View>
  )
}

/** The coloured band down a card's edge, morphing with the state like the ring does. */
export function StateBand({ health }: { health: Health }) {
  const p = useTheme()
  const k = useSharedValue(INDEX[health])
  const colors = [tone(p, 'healthy').band, tone(p, 'warning').band, tone(p, 'incident').band]
  useEffect(() => {
    k.value = withTiming(INDEX[health], { duration: 650, reduceMotion: ReduceMotion.Never })
  }, [health, k])
  const style = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(k.value, [0, 1, 2], colors) }))
  return <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 5 }, style]} />
}
