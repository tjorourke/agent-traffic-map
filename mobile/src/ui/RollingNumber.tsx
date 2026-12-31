import { useEffect } from 'react'
import { Text, View, type TextStyle } from 'react-native'
import Animated, { FadeIn, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated'
import { useCalm } from './motion'

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
const fade = () => FadeIn.duration(260).reduceMotion(ReduceMotion.Never)

function Digit({ digit, height, style }: { digit: number; height: number; style: TextStyle }) {
  // Starts at nought, so a number counts up when it first appears.
  const y = useSharedValue(0)
  useEffect(() => {
    y.value = withSpring(-digit * height, { damping: 16, stiffness: 130, mass: 0.8 })
  }, [digit, height, y])
  const roll = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }))
  return (
    <Animated.View entering={fade()} style={{ height, overflow: 'hidden' }}>
      <Animated.View style={roll}>
        {DIGITS.map((d) => (
          <Text key={d} allowFontScaling={false} style={[style, { height, lineHeight: height }]}>{d}</Text>
        ))}
      </Animated.View>
    </Animated.View>
  )
}

/**
 * A number whose digits roll to their new value, like the numeric text
 * transition on iOS. With Reduce Motion on it cross-fades instead.
 */
export function RollingNumber({ value, height, style }: { value: number; height: number; style: TextStyle }) {
  const calm = useCalm()
  const s = String(Math.max(0, Math.round(value)))
  if (calm) {
    return <Animated.Text key={s} entering={fade()} allowFontScaling={false} style={[style, { height, lineHeight: height }]}>{s}</Animated.Text>
  }
  return (
    <View style={{ flexDirection: 'row', height }} accessible accessibilityLabel={s}>
      {s.split('').map((ch, i) => (
        // Keyed from the right, so the units stay the units when a digit is added.
        <Digit key={s.length - i} digit={Number(ch)} height={height} style={style} />
      ))}
    </View>
  )
}
