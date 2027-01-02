import { Text, View } from 'react-native'
import { useApprovals } from '../approvals-state'
import { Button, Glass, Rise } from './kit'
import { font, useTheme } from './theme'

/** What the Approvals tab shows before the list: connect a server, sign in, or an error. */
export function ApprovalGate() {
  const p = useTheme()
  const a = useApprovals()
  const body = (title: string, text: string, action?: { label: string; onPress: () => void; disabled?: boolean }) => (
    <Rise>
      <Glass style={{ gap: 12, paddingVertical: 22 }}>
        <Text style={{ fontFamily: font.bold, fontSize: 20, color: p.ink }}>{title}</Text>
        <Text style={{ fontFamily: font.regular, fontSize: 15.5, lineHeight: 22, color: p.ink2 }}>{text}</Text>
        {a.error && a.gate !== 'not-approver' ? <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.block }}>{a.error}</Text> : null}
        {action ? <View style={{ marginTop: 4 }}><Button primary label={action.label} onPress={action.onPress} disabled={action.disabled} testID="approvals-action" /></View> : null}
      </Glass>
    </Rise>
  )
  switch (a.gate) {
    case 'no-server':
      return body('Connect to your server', 'Approvals come from the kagent Traffic Flow server. Connect this phone in Settings, or scan the QR code under Connect a phone in the web app.')
    case 'sign-in':
      return body('Sign in to review approvals', 'Sign in with your Keycloak account. Your decision is sent with your own sign-in, so it is recorded as you.',
        { label: a.signingIn ? 'Signing in…' : 'Sign in with Keycloak', onPress: () => { a.signIn() }, disabled: a.signingIn })
    case 'not-approver':
      return body('Approver group required', `Approvals need membership in ${a.group}.${a.signedIn ? '' : ''}`,
        a.signedIn ? { label: 'Sign out', onPress: () => { a.signOut() } } : undefined)
    case 'error':
      return body('Approvals could not be loaded', a.error || 'The server could not be reached.', { label: 'Try again', onPress: () => { a.refresh() } })
    default:
      return body('Approvals', 'Checking for approvals…')
  }
}
