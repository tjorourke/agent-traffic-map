import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { Platform, View } from 'react-native'

// Android only: agenttraffic:///pin?widget=TrafficSmall asks the launcher to add
// that widget to the Home Screen. Settings will get a button for this; for now
// it is how the mockup screenshots place the widgets.
export default function Pin() {
  const { widget } = useLocalSearchParams<{ widget?: string }>()
  useEffect(() => {
    if (Platform.OS === 'android' && widget) {
      const { requestPinWidget } = require('react-native-android-widget')
      requestPinWidget({ widgetName: widget }).catch(() => {})
    }
    router.replace('/')
  }, [widget])
  return <View />
}
