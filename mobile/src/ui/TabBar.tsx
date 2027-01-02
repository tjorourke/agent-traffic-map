import { BlurView } from 'expo-blur'
import { router, usePathname } from 'expo-router'
import { useEffect, useState } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { tone } from '../shared/palette'
import { useApprovals } from '../approvals-state'
import { useStore } from '../state'
import { SPRING, tick, useCalm } from './motion'
import { font, useTheme } from './theme'

const TABS = [
  { href: '/', label: 'Status' },
  { href: '/alerts', label: 'Alerts' },
  { href: '/agents', label: 'Agents' },
  { href: '/workers', label: 'Workers' },
  { href: '/approvals', label: 'Approvals' },
] as const

function Badge({ count, color, ink }: { count: number; color: string; ink: string }) {
  const calm = useCalm()
  const scale = useSharedValue(1)
  useEffect(() => {
    if (!calm) scale.value = withSequence(withTiming(1.35, { duration: 120 }), withSpring(1, { damping: 8, stiffness: 240 }))
  }, [count, calm, scale])
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }))
  return (
    <Animated.View style={[{ minWidth: 20, paddingHorizontal: 5, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: color }, style]}>
      <Text style={{ fontFamily: font.bold, fontSize: 12, color: ink }}>{count > 99 ? '99+' : count}</Text>
    </Animated.View>
  )
}

export function TabBar() {
  const p = useTheme()
  const insets = useSafeAreaInsets()
  const path = usePathname()
  const { snapshot } = useStore()
  const open = snapshot?.alerts.filter((a) => !a.resolved).length ?? 0
  const approvals = useApprovals()
  const waiting = ((approvals.gate === 'ok' || approvals.gate === 'sample') ? approvals.pending.length : 0) + (approvals.reconnects?.length ?? 0)
  // Settings and what it opens belong to the cog in the header, so no tab is lit there.
  const active = path.startsWith('/alert/') ? '/alerts' : path.startsWith('/approval/') ? '/approvals' : path.startsWith('/agent') ? '/agents' : path
  const [slots, setSlots] = useState<Record<string, { x: number; w: number }>>({})
  const x = useSharedValue(0)
  const w = useSharedValue(0)
  const placed = useSharedValue(0)
  const slot = slots[active]

  // The pill behind the labels slides to the tab that is open.
  useEffect(() => {
    if (!slot) {
      placed.value = withTiming(0, { duration: 160 })
      return
    }
    if (placed.value === 0) {
      x.value = slot.x
      w.value = slot.w
      placed.value = withTiming(1, { duration: 200 })
    } else {
      x.value = withSpring(slot.x, SPRING)
      w.value = withSpring(slot.w, SPRING)
    }
  }, [slot, x, w, placed])
  const pill = useAnimatedStyle(() => ({ opacity: placed.value, width: w.value, transform: [{ translateX: x.value }] }))

  // Real blur on iOS. Android's is costly, so it gets the solid card colour.
  const glass = Platform.OS === 'ios'
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: p.glassLine, backgroundColor: glass ? 'transparent' : p.card }}>
      {glass ? <BlurView intensity={50} tint={p.dark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} /> : null}
      {glass ? <View style={[StyleSheet.absoluteFill, { backgroundColor: p.glass }]} /> : null}
      <View style={{ flexDirection: 'row', paddingBottom: Math.max(insets.bottom, 8), paddingTop: 8, paddingLeft: Math.max(insets.left, 10), paddingRight: Math.max(insets.right, 10), justifyContent: 'center' }}>
        <Animated.View style={[{ position: 'absolute', top: 8, left: 0, height: 44, borderRadius: 12, backgroundColor: p.raise, borderWidth: 1, borderColor: p.glassLine }, pill]} />
        {TABS.map((t) => {
          const on = active === t.href
          return (
            <Pressable key={t.href} testID={`tab-${t.label.toLowerCase()}`} accessibilityRole="tab" accessibilityState={{ selected: on }}
              onLayout={(e) => { const { x: lx, width } = e.nativeEvent.layout; setSlots((s) => (s[t.href]?.x === lx && s[t.href]?.w === width ? s : { ...s, [t.href]: { x: lx, w: width } })) }}
              onPress={() => { if (!on) tick(); router.replace(t.href) }}
              style={{ flex: 1, maxWidth: 220, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 4, paddingHorizontal: 2 }}>
              <Text numberOfLines={1} allowFontScaling={false} style={{ fontFamily: on ? font.bold : font.medium, fontSize: 13, color: on ? p.accent : p.muted }}>{t.label}</Text>
              {t.href === '/alerts' && open > 0 && snapshot ? <Badge count={open} color={tone(p, snapshot.health).band} ink={p.dark ? '#141517' : '#fff'} /> : null}
              {t.href === '/approvals' && waiting > 0 ? <Badge count={waiting} color={p.bandAmber} ink={p.dark ? '#141517' : '#fff'} /> : null}
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}
