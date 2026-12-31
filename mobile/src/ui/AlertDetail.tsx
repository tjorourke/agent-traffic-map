import { Linking, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'
import { ago, webLink, type Alert } from '../shared/model'
import { useStore } from '../state'
import { Button, Glass, Label, Pill } from './kit'
import { slide, useCalm } from './motion'
import { font, useTheme } from './theme'

function Field({ name, value, last }: { name: string; value?: string; last?: boolean }) {
  const p = useTheme()
  if (!value) return null
  return (
    <View style={{ flexDirection: 'row', gap: 12, paddingVertical: 11, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <Text style={{ width: 96, fontFamily: font.medium, fontSize: 14.5, color: p.muted }}>{name}</Text>
      <Text selectable style={{ flex: 1, fontFamily: font.mono, fontSize: 14.5, color: p.ink }}>{value}</Text>
    </View>
  )
}

export function AlertDetail({ alert }: { alert: Alert }) {
  const p = useTheme()
  const calm = useCalm()
  const { serverUrl, sampleData } = useStore()
  const when = new Date(alert.at)
  const canOpen = !!serverUrl && !sampleData
  const fields = [['Agent', alert.agent], ['Namespace', alert.namespace], ['Gateway', alert.gateway], ['Target', alert.target], ['Policy', alert.policy]].filter(([, v]) => v) as [string, string][]
  return (
    <Animated.View entering={slide(calm)} style={{ gap: 12 }}>
      <Glass>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Pill label={alert.resolved ? 'Resolved' : alert.severity === 'incident' ? 'Incident' : 'Warning'} health={alert.severity} quiet={alert.resolved} />
          <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted }}>
            {ago(alert.at)} · {when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </Text>
        </View>
        <Text style={{ fontFamily: font.bold, fontSize: 22, letterSpacing: -0.3, color: p.ink }}>{alert.title}</Text>
        <Label style={{ marginTop: 14, marginBottom: 4 }}>Reason</Label>
        <Text style={{ fontFamily: font.regular, fontSize: 16, lineHeight: 23, color: p.ink2 }}>{alert.reason}</Text>
      </Glass>
      {fields.length ? (
        <Glass style={{ paddingVertical: 6 }}>
          {fields.map(([name, value], i) => <Field key={name} name={name} value={value} last={i === fields.length - 1} />)}
        </Glass>
      ) : null}
      <Button primary label="Open in web app" disabled={!canOpen} onPress={() => Linking.openURL(webLink(serverUrl, alert))} />
      {!canOpen ? (
        <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted, textAlign: 'center' }}>
          {sampleData ? 'This is a sample alert. Connect to a server in Settings to open real ones in the web app.' : 'Add a server URL in Settings to open alerts in the web app.'}
        </Text>
      ) : null}
    </Animated.View>
  )
}
