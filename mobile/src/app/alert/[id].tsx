import { router, useLocalSearchParams } from 'expo-router'
import { Text } from 'react-native'
import { useStore } from '../../state'
import { AlertDetail } from '../../ui/AlertDetail'
import { Glass, Rise, Screen } from '../../ui/kit'
import { font, useTheme } from '../../ui/theme'

export default function AlertScreen() {
  const p = useTheme()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { snapshot } = useStore()
  // An alert reached from a notification may have dropped off the list by the time it is opened.
  const alert = snapshot?.alerts.find((a) => a.id === id)
  const back = () => (router.canGoBack() ? router.back() : router.replace('/alerts'))
  return (
    <Screen title="Alert" health={snapshot?.health} right={<Text onPress={back} accessibilityRole="button" style={{ fontFamily: font.semi, fontSize: 16, color: p.accent, paddingVertical: 6 }}>‹ Alerts</Text>}>
      {alert ? <AlertDetail alert={alert} /> : (
        <Rise>
          <Glass><Text style={{ fontFamily: font.medium, fontSize: 15.5, lineHeight: 22, color: p.muted }}>{snapshot ? 'This alert is no longer in the list.' : 'Waiting for the server.'}</Text></Glass>
        </Rise>
      )}
    </Screen>
  )
}
