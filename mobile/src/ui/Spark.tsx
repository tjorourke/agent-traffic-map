import { View } from 'react-native'

/** True when a series has something to draw. An agent with no calls has no sparkline. */
export const hasSeries = (series: number[]) => series.length > 1 && series.some((v) => v > 0)

/** A sparkline as thin bars: requests over the window, oldest on the left. With no width it fills the row it is in. */
export function Spark({ series, color, width, height }: { series: number[]; color: string; width?: number; height: number }) {
  const top = Math.max(...series, 1)
  const gap = width ? 1.5 : 3
  const bar = width ? Math.max(1, (width - gap * (series.length - 1)) / series.length) : undefined
  return (
    <View accessible accessibilityRole="image" accessibilityLabel="Requests over the window" style={{ width, alignSelf: width ? undefined : 'stretch', height, flexDirection: 'row', alignItems: 'flex-end', gap }}>
      {series.map((v, i) => (
        <View key={i} style={{ width: bar, flex: bar ? undefined : 1, height: Math.max(1.5, (v / top) * height), borderRadius: bar ? bar / 2 : 3, backgroundColor: color, opacity: v ? 0.9 : 0.3 }} />
      ))}
    </View>
  )
}
