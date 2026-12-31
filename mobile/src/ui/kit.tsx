import { LinearGradient } from 'expo-linear-gradient'
import type { ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Health } from '../shared/model'
import { tone } from '../shared/palette'
import { font, useTheme, useWide } from './theme'

/** The canvas: the web app's flat background with two faint glows for the glass to sit on. */
export function Screen({ title, sub, right, children }: { title: string; sub?: string; right?: ReactNode; children: ReactNode }) {
  const p = useTheme()
  const insets = useSafeAreaInsets()
  const wide = useWide()
  return (
    <View style={{ flex: 1, backgroundColor: p.canvas }}>
      <LinearGradient
        colors={p.dark ? ['#20283a', '#17181c', p.canvas] : ['#e4ecfb', '#f1f2f8', p.canvas]}
        locations={[0, 0.45, 1]} start={{ x: 0, y: 0 }} end={{ x: 0.9, y: 0.75 }} style={StyleSheet.absoluteFill} />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 14, paddingBottom: 24, paddingHorizontal: wide ? 28 : 16,
          width: '100%', maxWidth: 980, alignSelf: 'center',
        }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 14 }}>
          <View style={{ flexShrink: 1 }}>
            <Text style={{ fontFamily: font.bold, fontSize: 28, letterSpacing: -0.6, color: p.ink }}>{title}</Text>
            {sub ? <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.muted, marginTop: 2 }}>{sub}</Text> : null}
          </View>
          {right}
        </View>
        {children}
      </ScrollView>
    </View>
  )
}

/** A glass card: translucent fill, a bright hairline, a soft shadow. */
export function Glass({ children, style, onPress, band }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; band?: string }) {
  const p = useTheme()
  const base: ViewStyle = {
    backgroundColor: p.glass, borderRadius: 18, borderWidth: 1, borderColor: p.glassLine,
    padding: 16, overflow: 'hidden',
    shadowColor: p.dark ? '#000' : '#141823', shadowOpacity: p.dark ? 0.35 : 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 5 },
  }
  const inner = (
    <>
      {band ? <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, backgroundColor: band }} /> : null}
      {children}
    </>
  )
  if (!onPress) return <View style={[base, style]}>{inner}</View>
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [base, style, pressed && { opacity: 0.8 }]}>
      {inner}
    </Pressable>
  )
}

const GLYPH: Record<Health, string> = { healthy: '✓', warning: '!', incident: '✕' }

/** The state mark: a filled disc with a tick, a bang or a cross, so colour is never the only cue. */
export function StateMark({ health, size = 22 }: { health: Health; size?: number }) {
  const p = useTheme()
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: tone(p, health).band, alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: size * 0.58, lineHeight: size * 0.74, color: p.dark ? '#141517' : '#ffffff' }}>{GLYPH[health]}</Text>
    </View>
  )
}

export function Pill({ label, health, quiet }: { label: string; health?: Health; quiet?: boolean }) {
  const p = useTheme()
  const t = health ? tone(p, health) : null
  return (
    <View style={{ alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 2, borderRadius: 99, backgroundColor: t && !quiet ? t.wash : p.raise, borderWidth: 1, borderColor: t && !quiet ? t.band : p.line }}>
      <Text style={{ fontFamily: font.semi, fontSize: 12.5, color: t && !quiet ? t.ink : p.muted }}>{label}</Text>
    </View>
  )
}

export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const p = useTheme()
  return <Text style={[{ fontFamily: font.bold, fontSize: 12, letterSpacing: 0.7, color: p.muted, textTransform: 'uppercase' }, style]}>{children}</Text>
}

export function Button({ label, onPress, primary, disabled }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  const p = useTheme()
  return (
    <Pressable
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => ({
        minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18,
        backgroundColor: primary ? p.accent : p.card, borderWidth: 1, borderColor: primary ? p.accent : p.line,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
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
          <Pressable key={o.value} onPress={() => onChange(o.value)} style={{ flex: 1, minHeight: 38, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? p.card : 'transparent', borderWidth: on ? 1 : 0, borderColor: p.line }}>
            <Text style={{ fontFamily: on ? font.semi : font.medium, fontSize: 14.5, color: on ? p.ink : p.muted }}>{o.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}
