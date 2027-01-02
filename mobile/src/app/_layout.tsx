import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter'
import { JetBrainsMono_500Medium, JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono'
import { useFonts } from 'expo-font'
import * as Linking from 'expo-linking'
import * as Notifications from 'expo-notifications'
import { router, Slot, useGlobalSearchParams } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { Health } from '../shared/model'
import { STATES } from '../shared/sample'
import { AgentFilterProvider } from '../agent-filters'
import { ApprovalsProvider } from '../approvals-state'
import { StoreProvider, useStore } from '../state'
import { DemoBar } from '../ui/DemoBar'
import { Header } from '../ui/Header'
import { TabBar } from '../ui/TabBar'
import { useTheme } from '../ui/theme'

// A link such as agenttraffic:///alerts?state=incident shows that sample state,
// and ?state=server goes back to the server. It is how the screenshots are driven.
function DemoFromLink() {
  const params = useGlobalSearchParams<{ state?: string }>()
  const url = Linking.useURL()
  const state = params.state ?? url?.match(/[?&]state=(\w+)/)?.[1]
  const { setDemo } = useStore()
  useEffect(() => {
    if (state === 'server') setDemo('off')
    else if (state && STATES.includes(state as Health)) setDemo(state as Health)
  }, [state, url, setDemo])
  return null
}

/** Tapping an alert's notification opens that alert. */
function OpenFromNotification() {
  useEffect(() => {
    const open = (r: Notifications.NotificationResponse | null) => {
      const url = r?.notification.request.content.data?.url
      if (typeof url === 'string' && (url.startsWith('agenttraffic:///alert/') || url.startsWith('agenttraffic:///approval/'))) router.push(url.replace('agenttraffic://', '') as never)
      else if (typeof url === 'string' && url.startsWith('https://')) Linking.openURL(url).catch(() => {})
    }
    try { open(Notifications.getLastNotificationResponse()) } catch { /* not on this platform */ }
    const sub = Notifications.addNotificationResponseReceivedListener(open)
    return () => sub.remove()
  }, [])
  return null
}

export default function Root() {
  const p = useTheme()
  const [ready] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, JetBrainsMono_500Medium, JetBrainsMono_700Bold })
  if (!ready) return <View style={{ flex: 1, backgroundColor: p.canvas }} />
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StoreProvider>
          <AgentFilterProvider>
          <ApprovalsProvider>
          <DemoFromLink />
          <OpenFromNotification />
          <StatusBar style={p.dark ? 'light' : 'dark'} />
          <View style={{ flex: 1, backgroundColor: p.canvas }}>
            <Header />
            <Slot />
            <DemoBar />
            <TabBar />
          </View>
        </ApprovalsProvider>
          </AgentFilterProvider>
        </StoreProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}
