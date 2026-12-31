import { Text } from 'react-native'
import { Glass, Rise } from './kit'
import { font, useTheme } from './theme'

/** Shown on Agents and Workers when the status carries no agents: an older server, or none has answered yet. */
export function NoFleet({ waiting }: { waiting: boolean }) {
  const p = useTheme()
  return (
    <Rise>
      <Glass testID="no-fleet" style={{ gap: 6, paddingVertical: 22 }}>
        <Text style={{ fontFamily: font.bold, fontSize: 18, color: p.ink }}>{waiting ? 'Waiting for the server' : 'Not reported by this server'}</Text>
        <Text style={{ fontFamily: font.medium, fontSize: 15, lineHeight: 21, color: p.muted }}>
          {waiting ? 'Agents and worker pools appear here once the server has answered.' : 'This server answers with the status and alerts only. Update it to a version that also sends agents and worker pools.'}
        </Text>
      </Glass>
    </Rise>
  )
}
