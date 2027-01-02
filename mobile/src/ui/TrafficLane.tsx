import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated'
import { agentFilterActive, filterAgents } from '../shared/agent-filters'
import type { Snapshot } from '../shared/model'
import { useAgentFilter } from '../agent-filters'
import { tone } from '../shared/palette'
import { dotsFor, sparksFor } from '../shared/rules'
import { Label } from './kit'
import { useCalm } from './motion'
import { font, useTheme } from './theme'

const TRACK_Y = 15
const DOT = 8
/** One trip from the agents to a destination. */
const TRIP_MS = 2600

function Dot({ from, to, delay, color, spark }: { from: number; to: number; delay: number; color: string; spark?: boolean }) {
  const t = useSharedValue(0)
  useEffect(() => {
    t.value = 0
    t.value = withDelay(delay, withRepeat(withTiming(1, { duration: TRIP_MS, easing: Easing.linear }), -1, false))
    return () => cancelAnimation(t)
  }, [delay, t])
  const style = useAnimatedStyle(() => {
    const v = t.value
    if (spark) {
      // Refused at the gateway: it gets half way, flares and is gone.
      const reach = Math.min(v / 0.46, 1)
      const flare = v < 0.46 ? 0 : Math.min((v - 0.46) / 0.22, 1)
      return {
        opacity: v === 0 || flare >= 1 ? 0 : 1 - flare,
        transform: [{ translateX: from + (to - from) * 0.5 * reach }, { scale: 1 + flare * 2.4 }],
      }
    }
    return {
      opacity: Math.min(v / 0.08, (1 - v) / 0.08, 1),
      transform: [{ translateX: from + (to - from) * v }, { scale: 1 }],
    }
  })
  return <Animated.View style={[{ position: 'absolute', left: -DOT / 2, top: TRACK_Y - DOT / 2, width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: color }, style]} />
}

function Node({ x, size, color, fill }: { x: number; size: number; color: string; fill: string }) {
  return <View style={{ position: 'absolute', left: x - size / 2, top: TRACK_Y - size / 2, width: size, height: size, borderRadius: size / 2, borderWidth: 2.5, borderColor: color, backgroundColor: fill }} />
}

/**
 * Calls flowing from the agents, through the gateway, to what they call. The
 * dots are the last minute's real traffic: more calls, more dots, and a red
 * flare at the gateway when calls were refused. When nothing was called,
 * nothing moves. It is a picture of the rate, not one dot per call.
 */
export function TrafficLane({ snapshot: s }: { snapshot: Snapshot }) {
  const p = useTheme()
  const calm = useCalm()
  const { filter } = useAgentFilter()
  const fleet = s.fleet?.agents ?? []
  const narrowed = agentFilterActive(filter) && fleet.length > 0
  const kept = narrowed ? filterAgents(fleet, filter).length : fleet.length
  const [w, setW] = useState(0)
  const { callsLastMinute: calls, deniedLastMinute: denied } = s.traffic
  const dots = dotsFor(calls)
  const sparks = sparksFor(denied, calls)
  const x0 = 12, x1 = Math.max(w - 12, 12), mid = (x0 + x1) / 2
  const red = tone(p, 'incident')
  const gateway = s.counts.gatewaysDown > 0 ? red.band : sparks ? tone(p, 'warning').band : tone(p, 'healthy').band
  const moving = !calm && w > 0

  return (
    <View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Label>Traffic now</Label>
        <Text style={{ fontFamily: font.semi, fontSize: 13.5, color: p.muted }}>
          {calls > 0 ? (
            <>
              <Text style={{ color: p.ink, fontVariant: ['tabular-nums'] }}>{calls.toLocaleString('en-GB')}</Text> calls a minute
              {denied > 0 ? <Text style={{ color: red.ink }}> · {denied} denied</Text> : null}
            </>
          ) : 'No calls in the last minute'}
        </Text>
      </View>
      <View style={{ height: 30, marginTop: 10 }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
        <View style={{ position: 'absolute', left: x0, right: 12, top: TRACK_Y - 1, height: 2, borderRadius: 1, backgroundColor: p.line }} />
        {moving ? Array.from({ length: dots }, (_, i) => (
          <Dot key={`d${i}-${dots}`} from={x0} to={x1} delay={(i * TRIP_MS) / dots} color={p.accent} />
        )) : null}
        {moving ? Array.from({ length: sparks }, (_, i) => (
          <Dot key={`s${i}-${sparks}`} spark from={x0} to={x1} delay={TRIP_MS * (0.35 + i * 0.5)} color={red.band} />
        )) : null}
        <Node x={x0} size={14} color={p.accent} fill={p.card} />
        <Node x={mid} size={20} color={gateway} fill={p.card} />
        <Node x={x1} size={14} color={p.mcp} fill={p.card} />
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
        <Text style={{ flex: 1, fontFamily: font.medium, fontSize: 12.5, color: p.muted }}>{narrowed ? kept + ' of ' + fleet.length + ' agents' : s.counts.agents + ' agents'}</Text>
        <Text style={{ flex: 1, fontFamily: font.medium, fontSize: 12.5, color: p.muted, textAlign: 'center' }}>Gateway</Text>
        <Text style={{ flex: 1, fontFamily: font.medium, fontSize: 12.5, color: p.muted, textAlign: 'right' }}>Models and tools</Text>
      </View>
    </View>
  )
}
