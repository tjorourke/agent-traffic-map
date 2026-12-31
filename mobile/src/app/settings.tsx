import * as Clipboard from 'expo-clipboard'
import { router } from 'expo-router'
import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { Platform, Pressable, Text, TextInput, View } from 'react-native'
import { REFRESH_MINUTES } from '../background'
import { allowNotifications, raiseAlert } from '../notify'
import { sendsTokenInClear } from '../shared/client'
import { connectRoute, parseConnectLink } from '../shared/link'
import { HEALTH_LABEL, lastAlert, MODE_LABEL } from '../shared/model'
import { tone } from '../shared/palette'
import { sample } from '../shared/sample'
import { useStore } from '../state'
import type { Demo } from '../storage'
import { Bleed, Button, Glass, Label, Rise, Screen, Segmented } from '../ui/kit'
import { font, useTheme, useWide } from '../ui/theme'

export default function Settings() {
  const p = useTheme()
  const wide = useWide()
  const { demo, setDemo, snapshot, sampleData, serverUrl, token, connect, refreshing, error, story, playStory, stopStory } = useStore()
  const [url, setUrl] = useState(serverUrl)
  const [tok, setTok] = useState(token)
  const [sent, setSent] = useState('')
  const [pasted, setPasted] = useState('')
  const [tokShown, setTokShown] = useState(false)
  const urlField = useRef<ComponentRef<typeof TextInput>>(null)
  const tokField = useRef<ComponentRef<typeof TextInput>>(null)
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

  // Neither field is a word or a sentence: no capitals, no corrections, no suggestions.
  const plain = { autoCapitalize: 'none', autoCorrect: false, spellCheck: false, autoComplete: 'off', importantForAutofill: 'no', editable: true, contextMenuHidden: false } as const

  // The Paste button. A whole connect link on the clipboard goes to the Connect screen, which asks first.
  const paste = async () => {
    const text = (await Clipboard.getStringAsync().catch(() => '')).trim()
    if (!text) return setPasted('There is nothing to paste.')
    const link = parseConnectLink(text)
    if (link) return router.push(connectRoute(link) as never)
    setTok(text.replace(/\s+/g, ''))
    setPasted('')
  }

  // The token field is deliberately not a system password field (secureTextEntry).
  // With one beside an address field, iOS takes the pair for a sign-in form: it
  // puts its Passwords and strong-password controls on both fields and offers to
  // save the token to the password manager when the screen closes. The field
  // hides the token itself instead: dots unless it is being edited.
  // A plain view, not an animated one: a form has to take a tap from its first frame.
  // Each label focuses its field too, so there is always a second way into it.
  const server = (
    <Glass style={{ gap: 8 }}>
      <Pressable onPress={() => urlField.current?.focus()} accessible={false}><Label>Server URL</Label></Pressable>
      <TextInput ref={urlField} value={url} onChangeText={setUrl} placeholder="https://agent-traffic.example.com" placeholderTextColor={p.lineStrong} {...plain} keyboardType="url" textContentType="URL" inputMode="url" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => tokField.current?.focus()} accessibilityLabel="Server URL" testID="server-url" style={input} />
      <Text style={hint}>The address of your Agent Traffic Map web app. The phone reads its status from the same server.</Text>
      <Pressable onPress={() => tokField.current?.focus()} accessible={false}><Label style={{ marginTop: 10 }}>Token</Label></Pressable>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <TextInput ref={tokField} value={tokShown ? tok : '•'.repeat(Math.min(tok.length, 24))} onChangeText={(t) => { if (tokShown) setTok(t) }} onFocus={() => setTokShown(true)} onBlur={() => setTokShown(false)} placeholder="Paste the status token" placeholderTextColor={p.lineStrong} {...plain} textContentType="none" keyboardType={Platform.OS === 'ios' ? 'ascii-capable' : 'visible-password'} returnKeyType="done" accessibilityLabel="Token" testID="token" style={[input, { flex: 1 }]} />
        <Button label="Paste" testID="paste-token" onPress={paste} />
      </View>
      {pasted ? <Text accessibilityRole="alert" style={hint}>{pasted}</Text> : null}
      <Text style={hint}>Read-only. Kept in this phone's secure storage and only ever sent to the server above. The server's README says where to find it.</Text>
      {sendsTokenInClear(url) ? (
        <Text style={[hint, { color: tone(p, 'warning').ink }]}>This address is plain http, so the token would cross the network unencrypted. Use https unless the network is your own.</Text>
      ) : null}
      <View style={{ marginTop: 6, gap: 8 }}>
        <Button primary label={connected && !changed ? 'Connected' : 'Connect'} testID="connect" disabled={!changed || (!url.trim() !== !tok.trim())} onPress={() => { connect({ serverUrl: url, token: tok }); allowNotifications().catch(() => {}) }} />
        <Button label="Scan QR code" testID="scan-qr" onPress={() => router.push('/scan')} />
      </View>
      <Text style={hint}>The quick way: in the web app, sign in, open the account menu and choose Connect a phone, then scan the code it shows.</Text>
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
          ? story ? 'The finance demo is playing: every figure and alert is made up.' : demo === 'off' ? 'No server is connected yet, so the app and its widgets are showing sample data.' : 'Sample data: every figure and alert in the app and its widgets is made up, and the server is not asked.'
          : 'The app and its widgets are showing what the server reports.'}
      </Text>
      <View style={{ height: 1, backgroundColor: p.line, marginVertical: 4 }} />
      <Label>Finance demo</Label>
      <Text style={hint}>
        {story
          ? 'The demo is playing. Its controls are at the bottom of every screen. Stopping it brings back what was shown before.'
          : 'A two and a half minute story played on this phone with made-up data: a token budget runs out, attacks are blocked, an agent goes round the gateway, then it all recovers. It raises example alerts and changes the widgets as it goes. No server is asked.'}
      </Text>
      {story
        ? <Button label="Stop the demo" testID="settings-stop-demo" onPress={stopStory} />
        : <Button primary label="Play finance demo" testID="settings-play-demo" onPress={() => { playStory(); router.replace('/') }} />}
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

  // One tree for both widths. The two columns and the single column are the same
  // views with different styles, so when the window changes width (a phone
  // unfolding, turning, or sharing the screen) React keeps the fields it has: a
  // field that is being typed in keeps its focus and the keyboard stays up.
  return (
    <Screen title="Settings" health={snapshot?.health}>
      <View testID="settings-layout" style={wide ? { flexDirection: 'row', gap: 16, alignItems: 'flex-start' } : { gap: 12 }}>
        {/* Side by side, only the outer edge of each column can reach under a strip at the side of the screen. */}
        <View testID="settings-form" style={wide ? { flex: 1 } : undefined}><Bleed right={!wide}>{server}</Bleed></View>
        <View style={wide ? { flex: 1, gap: 12 } : { gap: 12 }}><Bleed left={!wide}><Rise i={1}>{alerts}</Rise><Rise i={2}>{data}</Rise>{widgets ? <Rise i={3}>{widgets}</Rise> : null}</Bleed></View>
      </View>
    </Screen>
  )
}
