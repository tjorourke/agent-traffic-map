import * as Haptics from 'expo-haptics'
import * as LocalAuthentication from 'expo-local-authentication'
import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { useApprovals } from '../../approvals-state'
import { agoText, clockText, toolNames } from '../../shared/approvals'
import { ApprovalGate } from '../../ui/ApprovalGate'
import { HistoryRow } from '../approvals'
import { Button, Glass, Label, Rise, Screen } from '../../ui/kit'
import { font, useTheme } from '../../ui/theme'

/** Face ID, Touch ID or the passcode, when the phone has one set up. True when the approval may go ahead. */
async function confirmWithBiometrics(what: string): Promise<boolean> {
  try {
    // Only Face ID or Touch ID: a phone with just a passcode is not asked, and neither is one with nothing set up.
    const level = await LocalAuthentication.getEnrolledLevelAsync()
    if (level !== LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG && level !== LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK) return true
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: what, cancelLabel: 'Cancel' })
    return r.success
  } catch {
    return true
  }
}

function FlowStrip({ agent, tool }: { agent: string; tool: string }) {
  const p = useTheme()
  const rows: [string, string, string, string][] = [
    ['Agent', agent, p.lineStrong, p.muted],
    ['kagent HITL', 'Awaiting approval', p.bandAmber, p.warn],
    ['Tool call', tool, p.mcp, p.mcp],
  ]
  return (
    <View>
      {rows.map(([k, v, dot, fg], i) => (
        <View key={k} style={{ flexDirection: 'row', alignItems: 'stretch', gap: 12 }}>
          <View style={{ width: 14, alignItems: 'center' }}>
            <View style={{ width: 2, flex: 1, backgroundColor: i === 0 ? 'transparent' : p.line }} />
            <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: dot }} />
            <View style={{ width: 2, flex: 1, backgroundColor: i === rows.length - 1 ? 'transparent' : p.line }} />
          </View>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 9 }}>
            <Text style={{ fontFamily: font.bold, fontSize: 11.5, letterSpacing: 0.5, color: fg, textTransform: 'uppercase' }}>{k}</Text>
            <Text style={{ flexShrink: 1, fontFamily: font.semi, fontSize: 15, color: p.ink, textAlign: 'right' }}>{v}</Text>
          </View>
        </View>
      ))}
    </View>
  )
}

export default function ApprovalScreen() {
  const p = useTheme()
  const { id } = useLocalSearchParams<{ id: string }>()
  const a = useApprovals()
  const [reason, setReason] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const back = () => (router.canGoBack() ? router.back() : router.replace('/approvals'))
  const item = a.pending.find((x) => x.id === id)
  // A task decided earlier can come back as pending (a new request on the same task), so a
  // decision made on this phone only shows while the approval is no longer waiting.
  const done = id && !item ? a.decided[id] : undefined

  const decide = async (approved: boolean) => {
    if (!item) return
    setProblem('')
    if (approved && !(await confirmWithBiometrics(`Approve ${toolNames(item)}`))) return
    setBusy(true)
    try {
      await a.decide(item, approved, reason)
      Haptics.notificationAsync(approved ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning).catch(() => {})
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The decision could not be sent.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen title="Approval" back={{ label: 'Approvals', onPress: back }}>
      {a.gate !== 'ok' && a.gate !== 'sample' && !done ? <ApprovalGate /> : done ? (
        <Rise style={{ gap: 12 }}>
          <Glass style={{ gap: 6 }}>
            <Text testID="decision-done" style={{ fontFamily: font.bold, fontSize: 22, color: done.decision === 'approved' ? p.allow : p.block }}>
              {done.decision === 'approved' ? 'Approved' : 'Rejected'}
            </Text>
            <Text style={{ fontFamily: font.medium, fontSize: 15, color: p.ink2 }}>
              {(done.tools ?? []).join(', ') || 'The tool call'} on {done.agentRef}, recorded as {done.actorName || done.actorSub} at {clockText(done.at)}.
            </Text>
            {done.reason ? <Text style={{ fontFamily: font.regular, fontSize: 15, color: p.ink2 }}>Reason: {done.reason}</Text> : null}
            <Text style={{ fontFamily: font.regular, fontSize: 14.5, color: p.muted }}>
              {done.decision === 'approved' ? 'The agent carries on with the tool call.' : 'The agent is told the call was rejected, with your reason.'}
            </Text>
          </Glass>
          <Button primary label="Back to Approvals" onPress={() => router.replace('/approvals')} />
          <Button label="View history" onPress={() => router.replace('/approvals?tab=history')} />
        </Rise>
      ) : !item ? (
        <Rise>
          <Glass><Text style={{ fontFamily: font.medium, fontSize: 15.5, lineHeight: 22, color: p.muted }}>This approval is no longer waiting. It may already have been decided.</Text></Glass>
          {a.audit.length ? <View style={{ marginTop: 12 }}><Glass style={{ paddingVertical: 2 }}>{a.audit.slice(0, 3).map((e, i) => <HistoryRow key={e.id} e={e} last={i === Math.min(3, a.audit.length) - 1} />)}</Glass></View> : null}
        </Rise>
      ) : (
        <Rise style={{ gap: 12 }}>
          <Glass style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 9, backgroundColor: p.washAmber }}>
                <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: p.warn }}>Awaiting approval</Text>
              </View>
              <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted }}>Requested {agoText(item.timestamp)}</Text>
            </View>
            <Text style={{ fontFamily: font.bold, fontSize: 22, letterSpacing: -0.3, color: p.ink }}>{toolNames(item)}</Text>
            <Text style={{ fontFamily: font.medium, fontSize: 15, color: p.muted }}>{item.agentRef}</Text>
            {item.hint ? <Text style={{ fontFamily: font.regular, fontSize: 15.5, lineHeight: 22, color: p.ink2 }}>{item.hint}</Text> : null}
          </Glass>

          <Glass style={{ gap: 10 }}>
            <Label>On the flow</Label>
            <FlowStrip agent={item.agent} tool={toolNames(item)} />
          </Glass>

          {(item.tools ?? []).map((t) => (
            <Glass key={t.id} style={{ gap: 8 }}>
              <Label>Arguments</Label>
              {Object.entries(t.args ?? {}).length ? Object.entries(t.args ?? {}).map(([k, v], i, all) => (
                <View key={k} style={{ flexDirection: 'row', gap: 12, paddingVertical: 8, borderBottomWidth: i === all.length - 1 ? 0 : 1, borderBottomColor: p.line }}>
                  <Text style={{ width: 110, fontFamily: font.medium, fontSize: 14.5, color: p.muted }}>{k}</Text>
                  <Text selectable style={{ flex: 1, fontFamily: font.mono, fontSize: 14.5, color: p.ink }}>{typeof v === 'string' ? v : JSON.stringify(v)}</Text>
                </View>
              )) : <Text style={{ fontFamily: font.medium, fontSize: 14.5, color: p.muted }}>No arguments.</Text>}
            </Glass>
          ))}

          <Glass style={{ gap: 12 }}>
            {rejecting ? (
              <>
                <Label>Reason for rejecting</Label>
                <TextInput testID="reject-reason" value={reason} onChangeText={setReason} placeholder="Tell the agent why" placeholderTextColor={p.muted} multiline
                  style={{ minHeight: 64, borderRadius: 10, borderWidth: 1, borderColor: p.line, padding: 10, fontFamily: font.regular, fontSize: 15.5, color: p.ink, backgroundColor: p.raise }} />
                <Button primary label={busy ? 'Sending…' : 'Confirm reject'} disabled={busy} onPress={() => decide(false)} testID="confirm-reject" />
                <Button label="Cancel" onPress={() => setRejecting(false)} />
              </>
            ) : (
              <>
                <Button primary label={busy ? 'Sending…' : 'Approve'} disabled={busy} onPress={() => decide(true)} testID="approve" />
                <PressReject onPress={() => setRejecting(true)} />
                <Text style={{ fontFamily: font.medium, fontSize: 13, color: p.muted, textAlign: 'center' }}>Approving asks for Face ID first. The decision is recorded as {a.signInName || 'you'}.</Text>
              </>
            )}
            {problem ? <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.block }}>{problem}</Text> : null}
          </Glass>
        </Rise>
      )}
    </Screen>
  )
}

function PressReject({ onPress }: { onPress: () => void }) {
  return <Button label="Reject…" onPress={onPress} testID="reject" />
}
