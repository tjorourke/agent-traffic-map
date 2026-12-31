import { useEffect, useState } from 'react'
import { Platform, Text, TextInput, View } from 'react-native'
import { REFRESH_MINUTES } from '../background'
import { allowNotifications, raiseAlert } from '../notify'
import { sendsTokenInClear } from '../shared/client'
import { HEALTH_LABEL, lastAlert, MODE_LABEL } from '../shared/model'
import { tone } from '../shared/palette'
import { sample } from '../shared/sample'
import { useStore } from '../state'
import type { Demo } from '../storage'
import { Button, Glass, Label, Rise, Screen, Segmented } from '../ui/kit'
import { font, useTheme, useWide } from '../ui/theme'

export default function Settings() {
  const p = useTheme()
  const wide = useWide()
  const { demo, setDemo, snapshot, sampleData, serverUrl, token, connect, refreshing, error } = useStore()
  const [url, setUrl] = useState(serverUrl)
  const [tok, setTok] = useState(token)
  const [sent, setSent] = useState('')
  useEffect(() => { setUrl(serverUrl); setTok(token) }, [serverUrl, token])

  const input = {
    minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: p.line, backgroundColor: p.card,
    paddingHorizontal: 14, fontFamily: font.mono, fontSize: 15, color: p.ink,
  } as const
  const hint = { fontFamily: font.medium, fontSize: 13.5, lineHeight: 19, color: p.muted } as const
  const connected = !!serverUrl && !!token
  const changed = url.trim() !== serverUrl || tok.trim() !== token
  const state = !connected ? '' : demo !== 'off' ? 'Connected, but showing sample data. Choose Server below to see the real figures.'
    : error ? error
    : snapshot ? `Connected. ${MODE_LABEL[snapshot.mode]} · ${HEALTH_LABEL[snapshot.health]}`
    : refreshing ? 'Connecting' : ''

  const server = (
    <Glass style={{ gap: 8 }}>
      <Label>Server URL</Label>
      <TextInput value={url} onChangeText={setUrl} placeholder="https://agent-traffic.example.com" placeholderTextColor={p.lineStrong} autoCapitalize="none" autoCorrect={false} keyboardType="url" accessibilityLabel="Server URL" style={input} />
      <Text style={hint}>The address of your Agent Traffic web app. The phone reads its status from the same server.</Text>
      <Label style={{ marginTop: 10 }}>Token</Label>
      <TextInput value={tok} onChangeText={setTok} placeholder="Paste the status token" placeholderTextColor={p.lineStrong} autoCapitalize="none" autoCorrect={false} secureTextEntry accessibilityLabel="Token" style={input} />
      <Text style={hint}>Read-only. Kept in this phone's secure storage and only ever sent to the server above. The server's README says where to find it.</Text>
      {sendsTokenInClear(url) ? (
        <Text style={[hint, { color: tone(p, 'warning').ink }]}>This address is plain http, so the token would cross the network unencrypted. Use https unless the network is your own.</Text>
      ) : null}
      <View style={{ marginTop: 6 }}>
        <Button primary label={connected && !changed ? 'Connected' : 'Connect'} disabled={!changed || (!url.trim() !== !tok.trim())} onPress={() => { connect({ serverUrl: url, token: tok }); allowNotifications().catch(() => {}) }} />
      </View>
      {state && !changed ? <Text style={[hint, { fontSize: 14.5, color: error && demo === 'off' ? tone(p, 'warning').ink : p.ink2 }]}>{state}</Text> : null}
      {connected ? <Text onPress={() => connect({ serverUrl: '', token: '' })} accessibilityRole="button" style={{ fontFamily: font.semi, fontSize: 14.5, color: p.accent, paddingVertical: 6 }}>Disconnect and forget the token</Text> : null}
    </Glass>
  )

  const alerts = (
    <Glass style={{ gap: 10 }}>
      <Label>Alerts</Label>
      <Text style={[hint, { fontSize: 14.5, color: p.ink2 }]}>
        The phone checks the server about every {REFRESH_MINUTES} minutes in the background and raises an alert here for a new incident or warning. The system decides exactly when that runs, so an alert can arrive some minutes after the event.
      </Text>
      <Button label="Send an example alert" onPress={async () => {
        const a = lastAlert(snapshot ?? sample('incident'))
        setSent((await allowNotifications()) && a && (await raiseAlert(a)) ? 'Sent.' : 'Notifications are turned off for this app.')
      }} />
      {sent ? <Text style={hint}>{sent}</Text> : null}
    </Glass>
  )

  const data = (
    <Glass style={{ gap: 10 }}>
      <Label>Data shown</Label>
      <Segmented<Demo> value={demo} onChange={setDemo} options={[{ value: 'off', label: 'Server' }, { value: 'healthy', label: 'Healthy' }, { value: 'warning', label: 'Warning' }, { value: 'incident', label: 'Incident' }]} />
      <Text style={hint}>
        {sampleData
          ? demo === 'off' ? 'No server is connected yet, so the app and its widgets are showing sample data.' : 'Sample data: every figure and alert in the app and its widgets is made up, and the server is not asked.'
          : 'The app and its widgets are showing what the server reports.'}
      </Text>
    </Glass>
  )

  const widgets = Platform.OS === 'android' ? (
    <Glass style={{ gap: 10 }}>
      <Label>Home Screen widgets</Label>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {([['TrafficSmall', 'Add small'], ['TrafficMedium', 'Add detail']] as const).map(([name, label]) => (
          <View key={name} style={{ flex: 1 }}>
            <Button label={label} onPress={() => { require('react-native-android-widget').requestPinWidget({ widgetName: name }).catch(() => {}) }} />
          </View>
        ))}
      </View>
    </Glass>
  ) : null

  return (
    <Screen title="Settings" health={snapshot?.health}>
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
          <Rise style={{ flex: 1 }}>{server}</Rise>
          <View style={{ flex: 1, gap: 12 }}><Rise i={1}>{alerts}</Rise><Rise i={2}>{data}</Rise>{widgets ? <Rise i={3}>{widgets}</Rise> : null}</View>
        </View>
      ) : (
        <View style={{ gap: 12 }}><Rise>{server}</Rise><Rise i={1}>{alerts}</Rise><Rise i={2}>{data}</Rise>{widgets ? <Rise i={3}>{widgets}</Rise> : null}</View>
      )}
    </Screen>
  )
}
