import { BlurView } from 'expo-blur'
import { router, usePathname } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useGutter } from './kit'
import { tick } from './motion'
import { font, useTheme } from './theme'

/** The name in the header. The Home Screen label is the same; the full name is "kagent Traffic Flow". */
export const APP_TITLE = 'kagent Traffic'

const ICON = require('../../assets/icon.png')

/**
 * A cog drawn from plain views, for Android, whose system font draws the gear
 * character as something closer to a target: four bars crossed make the eight
 * teeth, and a ring sits over the middle.
 */
function Cog({ size, color }: { size: number; color: string }) {
  const tooth = size * 0.2
  const ring = size * 0.72
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {[0, 45, 90, 135].map((deg) => (
        <View key={deg} style={{ position: 'absolute', width: tooth, height: size, justifyContent: 'space-between', transform: [{ rotate: `${deg}deg` }] }}>
          <View style={{ height: size * 0.22, borderRadius: 1.5, backgroundColor: color }} />
          <View style={{ height: size * 0.22, borderRadius: 1.5, backgroundColor: color }} />
        </View>
      ))}
      <View style={{ width: ring, height: ring, borderRadius: ring / 2, borderWidth: size * 0.2, borderColor: color }} />
    </View>
  )
}

/**
 * The bar at the top of every screen: the app's icon and name, and the cog that
 * opens Settings. Its background runs the full width, under any strip the
 * system keeps at the side; the icon, the name and the cog stay clear of it.
 */
export function Header() {
  const p = useTheme()
  const insets = useSafeAreaInsets()
  const gutter = useGutter()
  const path = usePathname()
  const inSettings = path.startsWith('/settings') || path.startsWith('/connect') || path.startsWith('/scan')
  const glass = Platform.OS === 'ios'
  const cog = inSettings ? p.accent : p.ink2
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: p.glassLine, backgroundColor: glass ? 'transparent' : p.card, zIndex: 2 }}>
      {glass ? <BlurView intensity={50} tint={p.dark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} /> : null}
      {glass ? <View style={[StyleSheet.absoluteFill, { backgroundColor: p.glass }]} /> : null}
      <View style={{ paddingTop: insets.top + 6, paddingBottom: 8, paddingLeft: Math.max(insets.left, gutter), paddingRight: Math.max(insets.right, gutter) }}>
        <View style={{ width: '100%', maxWidth: 980 - 2 * gutter, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Image source={ICON} accessibilityIgnoresInvertColors style={{ width: 30, height: 30, borderRadius: 7.5 }} />
          <Text testID="app-title" accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontFamily: font.bold, fontSize: 18.5, letterSpacing: -0.3, color: p.ink }}>{APP_TITLE}</Text>
          <Pressable
            testID="open-settings" accessibilityRole="button" accessibilityLabel="Settings" accessibilityState={{ selected: inSettings }} hitSlop={6}
            onPress={() => { tick(); if (inSettings) router.replace('/'); else router.navigate('/settings') }}
            style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: inSettings ? p.raise : 'transparent', borderWidth: 1, borderColor: inSettings ? p.glassLine : 'transparent', opacity: pressed ? 0.6 : 1 })}>
            {Platform.OS === 'ios'
              ? <SymbolView name="gearshape.fill" size={22} tintColor={cog} />
              : <Cog size={22} color={cog} />}
          </Pressable>
        </View>
      </View>
    </View>
  )
}
