import { router, useLocalSearchParams } from 'expo-router'
import { Text } from 'react-native'
import { useStore } from '../../state'
import { AlertDetail } from '../../ui/AlertDetail'
import { Screen } from '../../ui/kit'
import { font, useTheme } from '../../ui/theme'

export default function AlertScreen() {
  const p = useTheme()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { snapshot } = useStore()
  const alert = snapshot.alerts.find((a) => a.id === id) ?? snapshot.alerts[0]
  const back = () => (router.canGoBack() ? router.back() : router.replace('/alerts'))
  return (
    <Screen title="Alert" right={<Text onPress={back} style={{ fontFamily: font.semi, fontSize: 16, color: p.accent, paddingVertical: 6 }}>‹ Alerts</Text>}>
      {alert ? <AlertDetail alert={alert} /> : <Text style={{ fontFamily: font.medium, color: p.muted }}>This alert is no longer in the list.</Text>}
    </Screen>
  )
}
