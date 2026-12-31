import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import Swipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated'
import { ago, kindLabel, type Alert } from '../shared/model'
import { tone } from '../shared/palette'
import { FADE, SPRING, tick } from './motion'
import { font, useTheme } from './theme'

/** Opens and closes its content by height, so the rows below glide rather than jump. */
function Collapsible({ open, children }: { open: boolean; children: ReactNode }) {
  const [full, setFull] = useState(0)
  const h = useSharedValue(0)
  const o = useSharedValue(0)
  useEffect(() => {
    h.value = withTiming(open ? full : 0, { duration: 280, easing: Easing.out(Easing.cubic) })
    o.value = withTiming(open ? 1 : 0, FADE)
  }, [open, full, h, o])
  const style = useAnimatedStyle(() => ({ height: h.value, opacity: o.value }))
  return (
    <Animated.View style={[{ overflow: 'hidden' }, style]} pointerEvents={open ? 'auto' : 'none'}>
      <View style={{ position: 'absolute', left: 0, right: 0, top: 0 }} onLayout={(e) => setFull(e.nativeEvent.layout.height)}>
        {children}
      </View>
    </Animated.View>
  )
}

function Action({ label, color, ink, onPress }: { label: string; color: string; ink: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={{ width: 96, marginVertical: 5, marginLeft: 8, borderRadius: 12, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontFamily: font.semi, fontSize: 14.5, color: ink }}>{label}</Text>
    </Pressable>
  )
}

/** The buttons behind a row. The rows are glass, so the buttons stay invisible until the row is dragged off them. */
function Actions({ progress, children }: { progress: SharedValue<number>; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({ opacity: Math.min(Math.max(progress.value * 3, 0), 1) }))
  return <Animated.View style={[{ flexDirection: 'row' }, style]}>{children}</Animated.View>
}

interface Props {
  alert: Alert
  /** Tap. Without `expanded` it is the only action. */
  onPress: () => void
  selected?: boolean
  last?: boolean
  /** Given on the alerts list: a tap opens the row in place, and these are its buttons. */
  expanded?: boolean
  onDetails?: () => void
  /** Swipe left for this. Leave out when there is no web app to open. */
  onWeb?: () => void
}

export function AlertRow({ alert, onPress, selected, last, expanded, onDetails, onWeb }: Props) {
  const p = useTheme()
  const t = tone(p, alert.severity)
  const dim = alert.resolved
  const swipe = useRef<SwipeableMethods>(null)
  const turn = useSharedValue(0)
  useEffect(() => { turn.value = withSpring(expanded ? 1 : 0, SPRING) }, [expanded, turn])
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 90}deg` }] }))

  const row = (
    <View style={{ borderBottomWidth: last || selected ? 0 : 1, borderBottomColor: p.line }}>
      <Pressable
        onPress={onPress} accessibilityRole="button" accessibilityState={expanded === undefined ? undefined : { expanded }}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, marginHorizontal: -8,
          borderRadius: 12, backgroundColor: selected ? p.raise : 'transparent', opacity: pressed ? 0.7 : 1,
        })}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: dim ? p.lineStrong : t.band }} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.semi, fontSize: 16, color: p.ink }}>{alert.title}</Text>
            <Text style={{ fontFamily: font.medium, fontSize: 13, color: p.muted }}>{ago(alert.at)}</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 2 }}>
            <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.mono, fontSize: 13, color: p.ink2 }}>
              {alert.agent || alert.gateway}<Text style={{ color: p.muted }}>{alert.namespace ? ` · ${alert.namespace}` : ''}</Text>
            </Text>
            <Text style={{ fontFamily: font.semi, fontSize: 12.5, color: dim ? p.muted : t.ink }}>{dim ? 'Resolved' : kindLabel(alert.kind)}</Text>
          </View>
        </View>
        <Animated.Text style={[{ fontFamily: font.medium, fontSize: 20, color: p.lineStrong, marginTop: -2 }, chevron]}>›</Animated.Text>
      </Pressable>
      {expanded === undefined ? null : (
        <Collapsible open={expanded}>
          <View style={{ paddingLeft: 26, paddingRight: 4, paddingBottom: 14, gap: 10 }}>
            <Text style={{ fontFamily: font.regular, fontSize: 15, lineHeight: 21, color: p.ink2 }}>{alert.reason}</Text>
            {alert.target ? <Text numberOfLines={1} style={{ fontFamily: font.mono, fontSize: 13, color: p.muted }}>{alert.target}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 18 }}>
              <Text onPress={onDetails} accessibilityRole="button" style={{ fontFamily: font.semi, fontSize: 15, color: p.accent, paddingVertical: 4 }}>Details</Text>
              {onWeb ? <Text onPress={onWeb} accessibilityRole="button" style={{ fontFamily: font.semi, fontSize: 15, color: p.accent, paddingVertical: 4 }}>Open in web app</Text> : null}
            </View>
          </View>
        </Collapsible>
      )}
    </View>
  )
  if (expanded === undefined) return row
  const act = (fn?: () => void) => () => { swipe.current?.close(); tick(); fn?.() }
  return (
    <Swipeable
      ref={swipe} friction={1.8} rightThreshold={36} overshootRight={false}
      renderRightActions={(progress) => (
        <Actions progress={progress}>
          <Action label="Details" color={p.raise} ink={p.ink} onPress={act(onDetails)} />
          {onWeb ? <Action label="Web app" color={p.accent} ink={p.dark ? '#1a1030' : '#ffffff'} onPress={act(onWeb)} /> : null}
        </Actions>
      )}>
      {row}
    </Swipeable>
  )
}
