import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter'
import { JetBrainsMono_500Medium, JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono'
import { useFonts } from 'expo-font'
import * as Linking from 'expo-linking'
import { Slot, useGlobalSearchParams } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { Health } from '../shared/model'
import { STATES } from '../shared/sample'
import { StoreProvider, useStore } from '../state'
import { TabBar } from '../ui/TabBar'
import { useTheme } from '../ui/theme'

// A link such as agenttraffic:///alerts?state=incident picks the sample state.
// It is how the mockup screenshots are driven.
function MockStateFromLink() {
  const params = useGlobalSearchParams<{ state?: string }>()
  const url = Linking.useURL()
  const state = params.state ?? url?.match(/[?&]state=(\w+)/)?.[1]
  const { setState } = useStore()
  useEffect(() => {
    if (state && STATES.includes(state as Health)) setState(state as Health)
  }, [state, url, setState])
  return null
}

export default function Root() {
  const p = useTheme()
  const [ready] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, JetBrainsMono_500Medium, JetBrainsMono_700Bold })
  if (!ready) return <View style={{ flex: 1, backgroundColor: p.canvas }} />
  return (
    <SafeAreaProvider>
      <StoreProvider>
        <MockStateFromLink />
        <StatusBar style={p.dark ? 'light' : 'dark'} />
        <View style={{ flex: 1, backgroundColor: p.canvas }}>
          <Slot />
          <TabBar />
        </View>
      </StoreProvider>
    </SafeAreaProvider>
  )
}
