import { CameraView, useCameraPermissions } from 'expo-camera'
import { router } from 'expo-router'
import { useRef, useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { connectRoute, parseConnectLink } from '../shared/link'
import { Button, Glass, Label, Rise, Screen } from '../ui/kit'
import { tap } from '../ui/motion'
import { font, useTheme } from '../ui/theme'

// Scans the QR code the web app shows under "Connect a phone". Only a code that
// holds a whole connect link is taken, and even then the Connect screen shows the
// server's host and asks before anything is saved. What a code held is never logged.
export default function Scan() {
  const p = useTheme()
  const [permission, ask] = useCameraPermissions()
  const [note, setNote] = useState('')
  const done = useRef(false)
  const body = { fontFamily: font.medium, fontSize: 14.5, lineHeight: 21, color: p.ink2 } as const

  const onScanned = ({ data }: { data: string }) => {
    if (done.current) return
    const link = parseConnectLink(data)
    if (!link) {
      setNote('That is not a kagent Traffic code. In the web app, sign in, open the account menu and choose Connect a phone.')
      return
    }
    done.current = true
    tap()
    router.replace(connectRoute(link) as never)
  }

  return (
    <Screen title="Scan QR code">
      <Rise>
        <Glass style={{ gap: 12 }}>
          {!permission ? null : permission.granted ? (
            <>
              <Label>Point the camera at the code</Label>
              <View style={{ alignSelf: 'center', width: '100%', maxWidth: 420, aspectRatio: 1, borderRadius: 14, overflow: 'hidden', backgroundColor: '#000' }}>
                <CameraView
                  style={{ flex: 1 }} facing="back" testID="scan-camera"
                  barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  onBarcodeScanned={onScanned}
                  onMountError={() => setNote('The camera could not start. Enter the address and token in Settings instead.')} />
              </View>
              <Text style={body}>In the web app, sign in, open the account menu and choose Connect a phone.</Text>
            </>
          ) : (
            <>
              <Label>Camera access is needed</Label>
              <Text style={body}>The camera is used only to read the code. Nothing is recorded or kept.</Text>
              {permission.canAskAgain
                ? <Button primary label="Allow the camera" onPress={() => { ask().catch(() => {}) }} />
                : <Button primary label="Open the system settings" onPress={() => { Linking.openSettings().catch(() => {}) }} />}
            </>
          )}
          {note ? <Text accessibilityRole="alert" style={body}>{note}</Text> : null}
          <Button label="Cancel" onPress={() => router.replace('/settings')} />
        </Glass>
      </Rise>
    </Screen>
  )
}
