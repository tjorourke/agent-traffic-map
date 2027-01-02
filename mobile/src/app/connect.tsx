import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { Text, View } from 'react-native'
import { isLocal, sendsTokenInClear } from '../shared/client'
import { connection } from '../shared/link'
import { tone } from '../shared/palette'
import { useStore } from '../state'
import { Button, Glass, Label, Rise, Screen } from '../ui/kit'
import { font, useTheme } from '../ui/theme'

// agenttraffic://connect?url=…&token=… fills in the server, so a link or a QR
// code can set the phone up. A link can come from anywhere, so the person is
// shown the host and asked first, and the token always changes with the address:
// a link can never make the app send an existing token somewhere new. The one
// exception is a server on this device (or the emulator's host), which is how the
// test scripts connect and which nothing outside the phone can answer.
export default function Connect() {
  const p = useTheme()
  const { url = '', token = '' } = useLocalSearchParams<{ url?: string; token?: string }>()
  const { connect } = useStore()
  const link = connection(String(url), String(token))
  const accept = () => {
    if (!link) return
    connect({ serverUrl: link.serverUrl, token: link.token })
    router.replace('/')
  }
  useEffect(() => {
    if (link && isLocal(link.serverUrl)) accept()
    // Runs for the link that opened this screen, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link?.serverUrl, link?.token])

  const body = { fontFamily: font.medium, fontSize: 14.5, lineHeight: 21, color: p.ink2 } as const
  return (
    <Screen title="Connect">
      <Rise>
        <Glass style={{ gap: 12 }}>
          {link ? (
            <>
              <Label>Connect to this server?</Label>
              <Text selectable accessibilityLabel={`Server ${link.host}`} testID="connect-host" style={{ fontFamily: font.monoBold, fontSize: 20, color: p.ink }}>{link.host}</Text>
              <Text selectable style={{ fontFamily: font.mono, fontSize: 13.5, color: p.muted }}>{link.serverUrl}</Text>
              <Text style={body}>
                The app will read its status from this address and send it the token from the code or link. Only continue if it came from your own kagent Traffic Map web app.
              </Text>
              {sendsTokenInClear(link.serverUrl) ? (
                <Text style={[body, { color: tone(p, 'warning').ink }]}>This address is plain http, so the token would cross the network unencrypted.</Text>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><Button label="Cancel" onPress={() => router.replace('/settings')} /></View>
                <View style={{ flex: 1 }}><Button primary label="Connect" testID="connect-accept" onPress={accept} /></View>
              </View>
            </>
          ) : (
            <>
              <Label>This link is incomplete</Label>
              <Text style={body}>It needs both a server address and a token. Scan the code again, or enter them in Settings.</Text>
              <Button label="Open Settings" onPress={() => router.replace('/settings')} />
            </>
          )}
        </Glass>
      </Rise>
    </Screen>
  )
}
