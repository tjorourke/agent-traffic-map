import { router, useLocalSearchParams } from 'expo-router'
import { Text } from 'react-native'
import { useStore } from '../../state'
import { AgentDetail } from '../../ui/AgentDetail'
import { agentKey } from '../../ui/AgentRow'
import { Glass, Rise, Screen } from '../../ui/kit'
import { font, useTheme } from '../../ui/theme'

export default function AgentScreen() {
  const p = useTheme()
  // `id` is "namespace/name", and `from` says which tab it was opened from, so Back returns there.
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>()
  const { snapshot } = useStore()
  const agent = snapshot?.fleet?.agents.find((a) => agentKey(a) === id)
  const home = from === 'workers' ? { label: 'Workers', href: '/workers' } : { label: 'Agents', href: '/agents' }
  return (
    <Screen title="Agent" health={snapshot?.health} back={{ label: home.label, onPress: () => router.replace(home.href as never) }}>
      {agent ? <AgentDetail agent={agent} /> : (
        <Rise>
          <Glass><Text style={{ fontFamily: font.medium, fontSize: 15.5, lineHeight: 22, color: p.muted }}>{snapshot ? 'This agent is no longer in the list.' : 'Waiting for the server.'}</Text></Glass>
        </Rise>
      )}
    </Screen>
  )
}
