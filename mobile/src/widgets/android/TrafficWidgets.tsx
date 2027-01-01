// The two Android Home Screen widgets. react-native-android-widget draws these
// to a bitmap for a RemoteViews widget, so only its own primitives work here.
import { FlexWidget, TextWidget, type ColorProp } from 'react-native-android-widget'
import { clock, HEALTH_LABEL, lastAlert, metrics, type Health, type Snapshot } from '../../shared/model'
import { palette, tone, type Palette } from '../../shared/palette'

const hex = (c: string) => c as ColorProp
const GLYPH: Record<Health, string> = { healthy: '✓', warning: '!', incident: '✕' }
const OPEN_APP = { clickAction: 'OPEN_URI', clickActionData: { uri: 'agenttraffic:///' } } as const

function Mark({ p, health, size }: { p: Palette; health: Health; size: number }) {
  return (
    <FlexWidget style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: hex(tone(p, health).band), alignItems: 'center', justifyContent: 'center' }}>
      <TextWidget text={GLYPH[health]} style={{ fontSize: size * 0.56, fontFamily: 'Inter_700Bold', color: hex(p.dark ? '#141517' : '#ffffff') }} />
    </FlexWidget>
  )
}

function Shell({ p, health, children }: { p: Palette; health: Health; children: React.ReactNode }) {
  return (
    <FlexWidget {...OPEN_APP} style={{ width: 'match_parent', height: 'match_parent', borderRadius: 24, backgroundColor: hex(p.card), borderWidth: 1, borderColor: hex(p.line), overflow: 'hidden', flexDirection: 'row' }}>
      <FlexWidget style={{ width: 6, height: 'match_parent', backgroundColor: hex(tone(p, health).band) }} />
      <FlexWidget style={{ flex: 1, height: 'match_parent', paddingVertical: 14, paddingLeft: 14, paddingRight: 16, justifyContent: 'space-between' }}>
        {children}
      </FlexWidget>
    </FlexWidget>
  )
}

const Caption = ({ p }: { p: Palette }) => (
  <TextWidget text="KAGENT TRAFFIC" style={{ fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 0.06, color: hex(p.muted) }} />
)

export function TrafficSmall({ snapshot: s, dark }: { snapshot: Snapshot; dark: boolean }) {
  const p = palette(dark)
  return (
    <Shell p={p} health={s.health}>
      <Caption p={p} />
      <Mark p={p} health={s.health} size={56} />
      <FlexWidget style={{ width: 'match_parent' }}>
        <TextWidget text={HEALTH_LABEL[s.health]} maxLines={1} style={{ fontSize: 22, fontFamily: 'Inter_700Bold', color: hex(p.ink) }} />
        <TextWidget text={s.short} maxLines={2} truncate="END" style={{ fontSize: 14, fontFamily: 'Inter_500Medium', color: hex(p.ink2) }} />
      </FlexWidget>
    </Shell>
  )
}

export function TrafficMedium({ snapshot: s, dark }: { snapshot: Snapshot; dark: boolean }) {
  const p = palette(dark)
  const a = lastAlert(s)
  return (
    <Shell p={p} health={s.health}>
      <FlexWidget style={{ width: 'match_parent', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <FlexWidget style={{ flexDirection: 'row', alignItems: 'center', flexGap: 8 }}>
          <Mark p={p} health={s.health} size={30} />
          <TextWidget text={HEALTH_LABEL[s.health]} style={{ fontSize: 22, fontFamily: 'Inter_700Bold', color: hex(p.ink) }} />
        </FlexWidget>
        <Caption p={p} />
      </FlexWidget>
      <FlexWidget style={{ width: 'match_parent', flexDirection: 'row' }}>
        {metrics(s.counts).map((m) => (
          <FlexWidget key={m.key} style={{ flex: 1 }}>
            <TextWidget
              text={m.key === 'gatewaysDown' ? `${m.value}/${s.counts.gatewaysTotal}` : String(m.value)}
              style={{ fontSize: 30, fontFamily: 'Inter_700Bold', color: hex(m.value > 0 ? tone(p, m.tone).ink : p.ink) }} />
            <TextWidget text={m.key === 'gatewaysDown' ? 'Gateways down' : m.label} maxLines={1} style={{ fontSize: 12.5, fontFamily: 'Inter_600SemiBold', color: hex(p.muted) }} />
          </FlexWidget>
        ))}
      </FlexWidget>
      <FlexWidget style={{ width: 'match_parent', borderTopWidth: 1, borderTopColor: hex(p.line), paddingTop: 9, flexDirection: 'row', alignItems: 'center', flexGap: 6 }}>
        <TextWidget text={a?.resolved ? 'Last alert' : 'Latest'} style={{ fontSize: 13, fontFamily: 'Inter_700Bold', color: hex(p.muted) }} />
        <FlexWidget style={{ flex: 1 }}>
          <TextWidget
            text={a ? [a.title, a.agent || a.gateway].filter(Boolean).join(' · ') : 'No alerts yet'} maxLines={1} truncate="END" style={{ fontSize: 14, fontFamily: 'Inter_600SemiBold', color: hex(p.ink) }} />
        </FlexWidget>
        <TextWidget text={a ? clock(a.at) : ''} style={{ fontSize: 13, fontFamily: 'Inter_500Medium', color: hex(p.muted) }} />
      </FlexWidget>
    </Shell>
  )
}
