// The background refresh is defined before anything else, because the system can
// start the app with no screen just to run it.
import './src/background'
import 'expo-router/entry'
import { Platform } from 'react-native'

if (Platform.OS === 'android') {
  const { registerWidgetTaskHandler } = require('react-native-android-widget')
  const { widgetTaskHandler } = require('./src/widgets/android/refresh')
  registerWidgetTaskHandler(widgetTaskHandler)
}
