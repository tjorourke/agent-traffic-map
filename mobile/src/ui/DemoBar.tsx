import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { DEMO_SECONDS, DEMO_SPEEDS, DEMO_STEPS, demoTime } from '../shared/demo'
import { useStore, type Story } from '../state'
import { DemoBadge } from './kit'
import { tick } from './motion'
import { font, useTheme, useWide } from './theme'

const clockText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** Story seconds, kept current while it plays. Only this bar redraws on the timer, not the screens. */
function useStoryTime(story: Story): number {
  const [t, setT] = useState(() => demoTime(story.clock))
  useEffect(() => {
    setT(demoTime(story.clock))
    if (story.paused) return
    const timer = setInterval(() => setT(demoTime(story.clock)), 250)
    return () => clearInterval(timer)
  }, [story.clock, story.paused])
  return t
}

function Control({ label, onPress, on, testID, hint }: { label: string; onPress: () => void; on?: boolean; testID: string; hint?: string }) {
  const p = useTheme()
  return (
    <Pressable onPress={() => { tick(); onPress() }} accessibilityRole="button" accessibilityLabel={hint ?? label} accessibilityState={on === undefined ? undefined : { selected: on }} testID={testID} hitSlop={4}
      style={({ pressed }) => ({ minHeight: 40, minWidth: 44, paddingHorizontal: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? p.accent : p.raise, borderWidth: 1, borderColor: on ? p.accent : p.line, opacity: pressed ? 0.75 : 1 })}>
      <Text style={{ fontFamily: font.semi, fontSize: 14.5, color: on ? (p.dark ? '#1a1030' : '#ffffff') : p.ink }}>{label}</Text>
    </Pressable>
  )
}

function Bar({ story }: { story: Story }) {
  const p = useTheme()
  const wide = useWide()
  const insets = useSafeAreaInsets()
  const { toggleStory, restartStory, setStorySpeed, stopStory } = useStore()
  const t = useStoryTime(story)
  const step = DEMO_STEPS[story.step]
  const pad = wide ? 28 : 16
  // The line is set, not animated, four times a second: small enough steps to read as progress, and nothing to turn off for Reduce Motion.
  return (
    <View testID="demo-bar" style={{ borderTopWidth: 2, borderTopColor: p.accent, backgroundColor: p.card, paddingLeft: Math.max(insets.left, pad), paddingRight: Math.max(insets.right, pad), paddingTop: 10, paddingBottom: 10 }}>
      <View style={{ width: '100%', maxWidth: 924, alignSelf: 'center', gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <DemoBadge />
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.semi, fontSize: 13, color: p.muted }}>
            Made-up data · {step.chapter}
          </Text>
          <Text style={{ fontFamily: font.semi, fontSize: 13, color: p.muted, fontVariant: ['tabular-nums'] }}>{story.step + 1} of {story.steps} · {clockText(t)}</Text>
        </View>
        <View accessible accessibilityLiveRegion="polite">
          <Text testID="demo-step" style={{ fontFamily: font.bold, fontSize: 16, color: p.ink }}>{story.done ? 'Demo finished' : step.title}</Text>
          <Text numberOfLines={2} style={{ fontFamily: font.medium, fontSize: 13.5, lineHeight: 18.5, color: p.ink2, minHeight: 37 }}>{step.caption}</Text>
        </View>
        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: DEMO_SECONDS, now: Math.round(t) }} style={{ height: 6, borderRadius: 3, backgroundColor: p.raise, overflow: 'hidden' }}>
          <View style={{ width: `${(t / DEMO_SECONDS) * 100}%`, height: 6, borderRadius: 3, backgroundColor: p.accent }} />
          {DEMO_STEPS.slice(1).map((s) => (
            <View key={s.id} style={{ position: 'absolute', left: `${(s.at / DEMO_SECONDS) * 100}%`, top: 0, width: 2, height: 6, backgroundColor: p.card }} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Control testID="demo-toggle" label={story.done ? 'Play again' : story.paused ? 'Play' : 'Pause'} onPress={toggleStory} />
          <Control testID="demo-restart" label="Restart" onPress={restartStory} />
          <View style={{ flexDirection: 'row', gap: 4 }}>
            {DEMO_SPEEDS.map((s) => (
              <Control key={s} testID={`demo-speed-${s}`} label={`${s}x`} hint={`Speed ${s} times`} on={story.speed === s} onPress={() => setStorySpeed(s)} />
            ))}
          </View>
          <View style={{ flex: 1 }} />
          <Control testID="demo-stop" label="Stop" hint="Stop the demo" onPress={stopStory} />
        </View>
      </View>
    </View>
  )
}

/**
 * The finance demo's controls, on every screen for as long as the demo is on,
 * with the badge that says the figures are made up.
 */
export function DemoBar() {
  const { story } = useStore()
  return story ? <Bar story={story} /> : null
}
