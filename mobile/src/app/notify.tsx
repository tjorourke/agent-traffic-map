import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { View } from 'react-native'
import { allowNotifications, raiseAlert } from '../notify'
import { lastAlert } from '../shared/model'
import { sample, STATES } from '../shared/sample'
import type { Health } from '../shared/model'

// agenttraffic:///notify?state=incident&delay=5 raises the example alert for that
// sample state, then shows the status screen. Used for the notification screenshots.
export default function Notify() {
  const { state, delay } = useLocalSearchParams<{ state?: string; delay?: string }>()
  useEffect(() => {
    const s = STATES.includes(state as Health) ? (state as Health) : 'incident'
    const a = lastAlert(sample(s))
    if (a) allowNotifications().then((ok) => ok && raiseAlert(a, Number(delay) || 0)).catch(() => {})
    router.replace('/')
  }, [state, delay])
  return <View />
}
