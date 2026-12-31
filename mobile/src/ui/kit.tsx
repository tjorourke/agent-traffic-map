import { useCallback, type ReactNode } from 'react'
import { Platform, Pressable, RefreshControl, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import Animated, {
  cancelAnimation, Easing, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import { useEffect } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Health } from '../shared/model'
import { tone } from '../shared/palette'
import { useStore } from '../state'
import { Backdrop } from './Backdrop'
import { FADE, rise, tap, useCalm } from './motion'
import { font, useTheme, useWide } from './theme'

const PULL = 76

function PullDot({ i, pull, busy, color }: { i: number; pull: SharedValue<number>; busy: boolean; color: string }) {
  const hop = useSharedValue(0)
  const calm = useCalm()
  useEffect(() => {
    cancelAnimation(hop)
    hop.value = 0
    // Runs only while a refresh is in flight.
    if (busy && !calm) {
      hop.value = withDelay(i * 130, withRepeat(withSequence(
        withTiming(1, { duration: 300, easing: Easing.out(Easing.quad) }),
        withTiming(0, { duration: 300, easing: Easing.in(Easing.quad) }),
        withTiming(0, { duration: 180 }),
      ), -1, false))
    }
    return () => cancelAnimation(hop)
  }, [busy, calm, hop, i])
  const style = useAnimatedStyle(() => {
    // Each dot arrives a little later in the pull, so dragging reads as traffic lining up.
    const shown = busy ? 1 : Math.min(Math.max((pull.value - 0.18 * i) / 0.5, 0), 1)
    return { opacity: shown, transform: [{ translateY: -7 * hop.value }, { scale: 0.5 + 0.5 * shown + 0.25 * hop.value }] }
  })
  return <Animated.View style={[{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: color }, style]} />
}

/** The pull-to-refresh mark: three dots that line up as you pull and hop in turn while the refresh runs. */
function PullMark({ pull, busy, top }: { pull: SharedValue<number>; busy: boolean; top: number }) {
  const p = useTheme()
  const fade = useSharedValue(0)
  useEffect(() => { fade.value = withTiming(busy ? 1 : 0, FADE) }, [busy, fade])
  const style = useAnimatedStyle(() => ({ opacity: Math.max(fade.value, Math.min(pull.value * 1.6, 1)) }))
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', top, left: 0, right: 0, height: 22, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center' }, style]}>
      <PullDot i={0} pull={pull} busy={busy} color={p.accent} />
      <PullDot i={1} pull={pull} busy={busy} color={p.accent} />
      <PullDot i={2} pull={pull} busy={busy} color={p.mcp} />
    </Animated.View>
  )
}

/** A screen: the backdrop, a title, and its content. Pull down to refresh. */
export function Screen({ title, sub, right, health, children }: { title: string; sub?: string; right?: ReactNode; health?: Health; children: ReactNode }) {
  const p = useTheme()
  const insets = useSafeAreaInsets()
  const wide = useWide()
  const { refresh, refreshing } = useStore()
  const pull = useSharedValue(0)
  const onScroll = useAnimatedScrollHandler((e) => {
    pull.value = Math.min(Math.max(-e.contentOffset.y / PULL, 0), 1)
  })
  const onRefresh = useCallback(() => { refresh().then(tap) }, [refresh])
  return (
    <View style={{ flex: 1, backgroundColor: p.canvas }}>
      <Backdrop health={health} />
      <PullMark pull={pull} busy={refreshing} top={insets.top + 4} />
      <Animated.ScrollView
        onScroll={onScroll} scrollEventThrottle={16} alwaysBounceVertical
        keyboardShouldPersistTaps="handled"
        // The keyboard must never hide the field being typed in: the list makes room for it and scrolls the field into view.
        automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive"
        // The system spinner is made invisible: the dots above stand in for it.
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="transparent" colors={['transparent']} progressBackgroundColor="transparent" style={{ backgroundColor: 'transparent' }} />}
        contentContainerStyle={{
          paddingTop: insets.top + 14 + (Platform.OS === 'android' && refreshing ? 18 : 0), paddingBottom: 24,
          // A phone on its side, or one with a sensor at the edge, keeps its content clear of it.
          paddingLeft: Math.max(insets.left, wide ? 28 : 16), paddingRight: Math.max(insets.right, wide ? 28 : 16),
          width: '100%', maxWidth: 980, alignSelf: 'center',
        }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 14, gap: 10 }}>
          <View style={{ flexShrink: 1 }}>
            <Text style={{ fontFamily: font.bold, fontSize: 28, letterSpacing: -0.6, color: p.ink }}>{title}</Text>
            {sub ? <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.muted, marginTop: 2 }}>{sub}</Text> : null}
          </View>
          {right}
        </View>
        {children}
      </Animated.ScrollView>
    </View>
  )
}

/** Wraps a card so it rises into place, `i` places after the first. */
export function Rise({ i = 0, style, children }: { i?: number; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const calm = useCalm()
  return <Animated.View entering={rise(i, calm)} style={style}>{children}</Animated.View>
}

/** A glass card: translucent fill, a bright hairline, a soft shadow. */
export function Glass({ children, style, onPress, band }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; band?: ReactNode }) {
  const p = useTheme()
  const base: ViewStyle = {
    backgroundColor: p.glass, borderRadius: 18, borderWidth: 1, borderColor: p.glassLine,
    padding: 16, overflow: 'hidden',
    shadowColor: p.dark ? '#000' : '#141823', shadowOpacity: p.dark ? 0.35 : 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 5 },
  }
  const inner = <>{band}{children}</>
  if (!onPress) return <View style={[base, style]}>{inner}</View>
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [base, style, pressed && { opacity: 0.8 }]}>
      {inner}
    </Pressable>
  )
}

const GLYPH: Record<Health, string> = { healthy: '✓', warning: '!', incident: '✕' }

/** The small state mark: a filled disc with a tick, a bang or a cross, so colour is never the only cue. */
export function StateMark({ health, size = 22 }: { health: Health; size?: number }) {
  const p = useTheme()
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: tone(p, health).band, alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: size * 0.58, lineHeight: size * 0.74, color: p.dark ? '#141517' : '#ffffff' }}>{GLYPH[health]}</Text>
    </View>
  )
}

export function Pill({ label, health, quiet, dot }: { label: string; health?: Health; quiet?: boolean; dot?: string }) {
  const p = useTheme()
  const t = health ? tone(p, health) : null
  return (
    <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 2, borderRadius: 99, backgroundColor: t && !quiet ? t.wash : p.raise, borderWidth: 1, borderColor: t && !quiet ? t.band : p.line }}>
      {dot ? <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: dot }} /> : null}
      <Text style={{ fontFamily: font.semi, fontSize: 12.5, color: t && !quiet ? t.ink : p.muted }}>{label}</Text>
    </View>
  )
}

/** The mark that says the figures are the scripted demo, not a server's. Solid, so it is never missed. */
export function DemoBadge() {
  const p = useTheme()
  return (
    <View accessible accessibilityLabel="Demo: made-up data" testID="demo-badge" style={{ alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 7, backgroundColor: p.accent }}>
      <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: 12.5, letterSpacing: 1.1, color: p.dark ? '#1a1030' : '#ffffff' }}>DEMO</Text>
    </View>
  )
}

export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const p = useTheme()
  return <Text style={[{ fontFamily: font.bold, fontSize: 12, letterSpacing: 0.7, color: p.muted, textTransform: 'uppercase' }, style]}>{children}</Text>
}

export function Button({ label, onPress, primary, disabled, testID }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean; testID?: string }) {
  const p = useTheme()
  return (
    <Pressable
      onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} testID={testID}
      style={({ pressed }) => ({
        minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18,
        backgroundColor: primary ? p.accent : p.card, borderWidth: 1, borderColor: primary ? p.accent : p.line,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
      })}>
      <Text style={{ fontFamily: font.semi, fontSize: 16, color: primary ? (p.dark ? '#1a1030' : '#ffffff') : p.ink }}>{label}</Text>
    </Pressable>
  )
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const p = useTheme()
  return (
    <View style={{ flexDirection: 'row', backgroundColor: p.raise, borderRadius: 11, padding: 3, borderWidth: 1, borderColor: p.line }}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <Pressable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="button" accessibilityState={{ selected: on }} style={{ flex: 1, minHeight: 38, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? p.card : 'transparent', borderWidth: on ? 1 : 0, borderColor: p.line }}>
            <Text numberOfLines={1} style={{ fontFamily: on ? font.semi : font.medium, fontSize: 14, color: on ? p.ink : p.muted }}>{o.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}
