import { router, usePathname } from 'expo-router'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useStore } from '../state'
import { tone } from '../shared/palette'
import { font, useTheme } from './theme'

const TABS = [
  { href: '/', label: 'Status' },
  { href: '/alerts', label: 'Alerts' },
  { href: '/settings', label: 'Settings' },
] as const

export function TabBar() {
  const p = useTheme()
  const insets = useSafeAreaInsets()
  const path = usePathname()
  const { snapshot } = useStore()
  const open = snapshot.alerts.filter((a) => !a.resolved).length
  const active = path.startsWith('/alert') ? '/alerts' : path
  return (
    <View style={{ flexDirection: 'row', backgroundColor: p.card, borderTopWidth: 1, borderTopColor: p.line, paddingBottom: Math.max(insets.bottom, 8), paddingTop: 8, paddingHorizontal: 12, gap: 8, justifyContent: 'center' }}>
      {TABS.map((t) => {
        const on = active === t.href
        return (
          <Pressable key={t.href} onPress={() => router.replace(t.href)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            style={{ flex: 1, maxWidth: 220, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 7, backgroundColor: on ? p.raise : 'transparent' }}>
            <Text style={{ fontFamily: on ? font.bold : font.medium, fontSize: 15.5, color: on ? p.accent : p.muted }}>{t.label}</Text>
            {t.href === '/alerts' && open > 0 ? (
              <View style={{ minWidth: 22, paddingHorizontal: 6, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: tone(p, snapshot.health).band }}>
                <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: p.dark ? '#141517' : '#fff' }}>{open}</Text>
              </View>
            ) : null}
          </Pressable>
        )
      })}
    </View>
  )
}
