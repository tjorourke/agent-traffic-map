import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { Text, View } from 'react-native'
import { baseUrl, isLocal } from '../shared/client'
import { useStore } from '../state'
import { Button, Glass, Label, Rise, Screen } from '../ui/kit'
import { font, useTheme } from '../ui/theme'

// agenttraffic:///connect?url=…&token=… fills in the server, so a link or a QR
// code can set the phone up. A link can come from anywhere, so the person is
// asked first, and the token always changes with the address: a link can never
// make the app send an existing token somewhere new. The one exception is a
// server on this device (or the emulator's host), which is how the test scripts
// connect and which nothing outside the phone can answer.
export default function Connect() {
  const p = useTheme()
  const { url = '', token = '' } = useLocalSearchParams<{ url?: string; token?: string }>()
  const { connect } = useStore()
  const target = baseUrl(url)
  const ok = !!target && !!token
  const accept = () => { connect({ serverUrl: target, token }); router.replace('/') }
  useEffect(() => {
    if (ok && isLocal(target)) accept()
    // Runs for the link that opened this screen, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, token])

  return (
    <Screen title="Connect">
      <Rise>
        <Glass style={{ gap: 12 }}>
          {ok ? (
            <>
              <Label>Connect to this server?</Label>
              <Text selectable style={{ fontFamily: font.mono, fontSize: 16, color: p.ink }}>{target}</Text>
              <Text style={{ fontFamily: font.medium, fontSize: 14.5, lineHeight: 21, color: p.ink2 }}>
                The app will read its status from this address and send it the token in the link. Only continue if the link came from someone who runs your Agent Traffic server.
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><Button label="Cancel" onPress={() => router.replace('/settings')} /></View>
                <View style={{ flex: 1 }}><Button primary label="Connect" onPress={accept} /></View>
              </View>
            </>
          ) : (
            <>
              <Label>This link is incomplete</Label>
              <Text style={{ fontFamily: font.medium, fontSize: 14.5, lineHeight: 21, color: p.ink2 }}>It needs both a server address and a token. Enter them in Settings instead.</Text>
              <Button label="Open Settings" onPress={() => router.replace('/settings')} />
            </>
          )}
        </Glass>
      </Rise>
    </Screen>
  )
}
