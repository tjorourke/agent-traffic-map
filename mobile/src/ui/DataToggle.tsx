import { Pressable, Text, View } from 'react-native'
import { useStore } from '../state'
import { tick } from './motion'
import { font, useTheme } from './theme'

/** Switches the same saved setting as Settings > Data shown. */
export function DataToggle() {
  const p = useTheme()
  const { setDemo, sampleData, serverUrl, token, lastSample, demo, story } = useStore()
  const connected = !!serverUrl.trim() && !!token.trim()
  const chooseLive = () => {
    if (!connected) return
    tick()
    setDemo('off')
  }
  const chooseSample = () => {
    if (sampleData && !story && demo !== 'off') return
    tick()
    setDemo(lastSample ?? 'warning')
  }
  return (
    <View testID="data-toggle" style={{ flexDirection: 'row', alignSelf: 'center', padding: 2, borderRadius: 99, backgroundColor: p.raise, borderWidth: 1, borderColor: p.line }}>
      {([
        { id: 'live', label: 'Live', on: !sampleData && connected, disabled: !connected, press: chooseLive },
        { id: 'sample', label: 'Sample', on: sampleData, disabled: false, press: chooseSample },
      ] as const).map((o) => (
        <Pressable key={o.id} testID={'data-' + o.id} onPress={o.press} disabled={o.disabled}
          accessibilityRole="button" accessibilityLabel={o.id === 'live' ? 'Live data from the server' : 'Sample data'}
          accessibilityHint={o.disabled ? 'Connect a server in Settings to use live data' : undefined}
          accessibilityState={{ selected: o.on, disabled: o.disabled }} hitSlop={{ top: 6, bottom: 6 }}
          style={{ minHeight: 30, paddingHorizontal: 12, borderRadius: 99, alignItems: 'center', justifyContent: 'center', backgroundColor: o.on ? p.card : 'transparent', borderWidth: 1, borderColor: o.on ? p.line : 'transparent', opacity: o.disabled ? 0.4 : 1 }}>
          <Text numberOfLines={1} style={{ fontFamily: o.on ? font.semi : font.medium, fontSize: 13, color: o.on ? p.ink : p.muted }}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  )
}
