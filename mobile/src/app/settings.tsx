import { useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { raiseAlert } from '../notify'
import type { Health } from '../shared/model'
import { lastAlert } from '../shared/model'
import { useStore } from '../state'
import { Button, Glass, Label, Screen, Segmented } from '../ui/kit'
import { font, useTheme, useWide } from '../ui/theme'

export default function Settings() {
  const p = useTheme()
  const wide = useWide()
  const { state, setState, snapshot, serverUrl, setServerUrl, token, setToken } = useStore()
  const [sent, setSent] = useState('')
  const input = {
    minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: p.line, backgroundColor: p.card,
    paddingHorizontal: 14, fontFamily: font.mono, fontSize: 15, color: p.ink,
  } as const
  const hint = { fontFamily: font.medium, fontSize: 13.5, lineHeight: 19, color: p.muted } as const

  const server = (
    <Glass style={{ gap: 8 }}>
      <Label>Server URL</Label>
      <TextInput value={serverUrl} onChangeText={setServerUrl} placeholder="https://agent-traffic.example.com" placeholderTextColor={p.lineStrong} autoCapitalize="none" autoCorrect={false} keyboardType="url" style={input} />
      <Text style={hint}>The address of your Agent Traffic web app. The phone reads its status from the same server.</Text>
      <Label style={{ marginTop: 10 }}>Token</Label>
      <TextInput value={token} onChangeText={setToken} placeholder="Paste a read-only token" placeholderTextColor={p.lineStrong} autoCapitalize="none" autoCorrect={false} secureTextEntry style={input} />
      <Text style={hint}>Kept in the secure storage on this phone, and only ever sent to the server above.</Text>
    </Glass>
  )

  const alerts = (
    <Glass style={{ gap: 10 }}>
      <Label>Alerts</Label>
      <Text style={[hint, { fontSize: 14.5, color: p.ink2 }]}>
        Alerts are raised on this phone when a background refresh finds something new. The system decides how often that runs, so an alert can arrive some minutes after the event.
      </Text>
      <Button label="Send an example alert" onPress={async () => {
        const a = lastAlert(snapshot)
        setSent(a && (await raiseAlert(a)) ? 'Sent.' : 'Notifications are turned off for this app.')
      }} />
      {sent ? <Text style={hint}>{sent}</Text> : null}
    </Glass>
  )

  const mock = (
    <Glass style={{ gap: 10 }}>
      <Label>Sample data</Label>
      <Segmented<Health> value={state} onChange={setState} options={[{ value: 'healthy', label: 'Healthy' }, { value: 'warning', label: 'Warning' }, { value: 'incident', label: 'Incident' }]} />
      <Text style={hint}>Mockup build. Every figure and alert in the app and the widgets is sample data, and nothing is fetched from the server yet.</Text>
    </Glass>
  )

  return (
    <Screen title="Settings">
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>{server}</View>
          <View style={{ flex: 1, gap: 12 }}>{alerts}{mock}</View>
        </View>
      ) : (
        <View style={{ gap: 12 }}>{server}{alerts}{mock}</View>
      )}
    </Screen>
  )
}
