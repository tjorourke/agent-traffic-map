import { Pressable, Text, View } from 'react-native'
import { ago, KIND_LABEL, type Alert } from '../shared/model'
import { tone } from '../shared/palette'
import { font, useTheme } from './theme'

export function AlertRow({ alert, onPress, selected, last }: { alert: Alert; onPress: () => void; selected?: boolean; last?: boolean }) {
  const p = useTheme()
  const t = tone(p, alert.severity)
  const dim = alert.resolved
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, marginHorizontal: -8,
        borderRadius: 12, borderBottomWidth: last || selected ? 0 : 1, borderBottomColor: p.line,
        backgroundColor: selected ? p.raise : 'transparent', opacity: pressed ? 0.7 : 1,
      })}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: dim ? p.lineStrong : t.band }} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.semi, fontSize: 16, color: p.ink }}>{alert.title}</Text>
          <Text style={{ fontFamily: font.medium, fontSize: 13, color: p.muted }}>{ago(alert.at)}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 2 }}>
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.mono, fontSize: 13, color: p.ink2 }}>
            {alert.agent}<Text style={{ color: p.muted }}> · {alert.namespace}</Text>
          </Text>
          <Text style={{ fontFamily: font.semi, fontSize: 12.5, color: dim ? p.muted : t.ink }}>{dim ? 'Resolved' : KIND_LABEL[alert.kind]}</Text>
        </View>
      </View>
      <Text style={{ fontFamily: font.medium, fontSize: 20, color: p.lineStrong, marginTop: -2 }}>›</Text>
    </Pressable>
  )
}
