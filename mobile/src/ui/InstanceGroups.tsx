import { router } from 'expo-router'
import { Pressable, Text, View } from 'react-native'
import { groupInstances } from '../shared/instances'
import type { Agent } from '../shared/model'
import { Glass, Rise } from './kit'
import { font, useTheme } from './theme'

/** Summary on the Status screen, so every kagent instance is visible without opening another tab. */
export function InstanceSummary({ agents }: { agents: Agent[] }) {
  const p = useTheme()
  const groups = groupInstances(agents)
  if (!agents.some((a) => a.kagentInstance) || groups.length < 2) return null
  return (
    <Rise i={1}>
      <View testID="instance-summary" style={{ gap: 12 }}>
        {groups.map((g) => (
          <Pressable key={g.instance} testID={'instance-summary-' + g.instance} accessibilityRole="button" onPress={() => router.push('/agents')}>
            <Glass style={{ paddingVertical: 12, gap: 6 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <Text style={{ fontFamily: font.bold, fontSize: 15, color: p.ink }}>{g.instance}</Text>
                {g.nameClash ? <Text style={{ fontFamily: font.semi, fontSize: 13, color: p.warn }}>name clash</Text> : null}
              </View>
              <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.ink2 }}>{g.agents.map((a) => a.name).join(', ')}</Text>
            </Glass>
          </Pressable>
        ))}
      </View>
    </Rise>
  )
}
