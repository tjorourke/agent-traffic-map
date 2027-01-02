import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Linking, Pressable, Text, View } from 'react-native'
import { useApprovals } from '../approvals-state'
import { agoText, clockText, toolNames, type ApprovalAuditEntry, type PendingApproval } from '../shared/approvals'
import { ApprovalGate } from '../ui/ApprovalGate'
import { Glass, Label, Rise, Screen, Segmented } from '../ui/kit'
import { tick } from '../ui/motion'
import { font, useTheme } from '../ui/theme'

type Tab = 'pending' | 'history'

function PendingRow({ item, last }: { item: PendingApproval; last: boolean }) {
  const p = useTheme()
  return (
    <Pressable testID={`approval-${item.id}`} accessibilityRole="button" accessibilityLabel={`Review ${toolNames(item)} from ${item.agentRef}`}
      onPress={() => { tick(); router.push(`/approval/${encodeURIComponent(item.id)}`) }}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, paddingHorizontal: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line, opacity: pressed ? 0.7 : 1 })}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: p.bandAmber }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontFamily: font.semi, fontSize: 16.5, color: p.ink }}>{toolNames(item)}</Text>
        <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.muted }}>{item.agentRef}</Text>
      </View>
      <Text style={{ fontFamily: font.medium, fontSize: 13, color: p.muted }}>{agoText(item.timestamp)}</Text>
      <Text style={{ fontFamily: font.semi, fontSize: 20, color: p.muted }}>›</Text>
    </Pressable>
  )
}

export function HistoryRow({ e, last }: { e: ApprovalAuditEntry; last: boolean }) {
  const p = useTheme()
  const ok = e.decision === 'approved'
  const colour = !e.ok ? p.warn : ok ? p.allow : p.block
  const verb = !e.ok ? 'Not sent' : ok ? 'Approved' : e.decision === 'rejected' ? 'Rejected' : 'Decided'
  return (
    <View testID={`history-${e.id}`} style={{ paddingVertical: 12, paddingHorizontal: 14, gap: 3, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontFamily: font.bold, fontSize: 14, color: colour }}>{verb}</Text>
        <Text style={{ flex: 1, fontFamily: font.semi, fontSize: 15.5, color: p.ink }} numberOfLines={1}>{(e.tools ?? []).join(', ') || 'tool'}</Text>
        <Text style={{ fontFamily: font.medium, fontSize: 13, color: p.muted }}>{clockText(e.at)}</Text>
      </View>
      <Text style={{ fontFamily: font.medium, fontSize: 14, color: p.muted }}>{e.agentRef} · by {e.actorName || e.actorSub}</Text>
      {e.reason ? <Text style={{ fontFamily: font.regular, fontSize: 14.5, color: p.ink2 }}>Reason: {e.reason}</Text> : null}
      {!e.ok && e.error ? <Text style={{ fontFamily: font.regular, fontSize: 14, color: p.warn }}>{e.error}</Text> : null}
    </View>
  )
}

export default function Approvals() {
  const p = useTheme()
  const a = useApprovals()
  const params = useLocalSearchParams<{ tab?: string }>()
  const [tab, setTab] = useState<Tab>(params.tab === 'history' ? 'history' : 'pending')
  useEffect(() => { if (params.tab === 'history' || params.tab === 'pending') setTab(params.tab) }, [params.tab])

  const sub = a.gate === 'ok' || a.gate === 'sample'
    ? a.pending.length ? `${a.pending.length} waiting for you` : 'Nothing waiting'
    : 'kagent tool approvals'

  return (
    <Screen title="Approvals" sub={sub}>
      {a.reconnects.length ? (
        <View style={{ gap: 10, marginBottom: 14 }}>
          {a.reconnects.map((n) => (
            <Pressable key={n.id} testID={'reconnect-' + n.id} onPress={() => Linking.openURL(n.consentUrl)} accessibilityRole="link"
              style={{ padding: 14, borderRadius: 16, backgroundColor: p.card, borderWidth: 1, borderColor: p.line, gap: 4 }}>
              <Text style={{ fontFamily: font.bold, fontSize: 16, color: p.ink }}>{n.title}</Text>
              <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.accent }}>Open the connectors page</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {a.gate !== 'ok' && a.gate !== 'sample' ? <ApprovalGate /> : (
        <View style={{ gap: 14 }}>
          <Segmented<Tab> value={tab} onChange={setTab} options={[
            { value: 'pending', label: `Pending (${a.pending.length})` },
            { value: 'history', label: `History (${a.audit.length})` },
          ]} />
          {tab === 'pending' ? (
            <Rise>
              {a.pending.length ? (
                <Glass style={{ paddingVertical: 2 }}>
                  {a.pending.map((item, i) => <PendingRow key={item.id} item={item} last={i === a.pending.length - 1} />)}
                </Glass>
              ) : (
                <Glass style={{ alignItems: 'center', paddingVertical: 28, gap: 8 }}>
                  <Text style={{ fontFamily: font.bold, fontSize: 20, color: p.ink }}>All clear</Text>
                  <Text style={{ fontFamily: font.medium, fontSize: 15, color: p.muted, textAlign: 'center' }}>No agent is waiting for an approval.</Text>
                </Glass>
              )}
            </Rise>
          ) : (
            <Rise>
              {a.audit.length ? (
                <Glass style={{ paddingVertical: 2 }}>
                  {a.audit.map((e, i) => <HistoryRow key={e.id} e={e} last={i === a.audit.length - 1} />)}
                </Glass>
              ) : (
                <Glass style={{ alignItems: 'center', paddingVertical: 28 }}>
                  <Text style={{ fontFamily: font.medium, fontSize: 15, color: p.muted }}>No decisions recorded yet.</Text>
                </Glass>
              )}
            </Rise>
          )}
          {a.signedIn ? (
            <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6 }}>
              <Text style={{ fontFamily: font.medium, fontSize: 13.5, color: p.muted }}>Signed in as {a.signInName || 'you'}</Text>
              <Pressable onPress={a.signOut} accessibilityRole="button" hitSlop={8}><Text style={{ fontFamily: font.semi, fontSize: 13.5, color: p.accent }}>Sign out</Text></Pressable>
            </View>
          ) : (
            <Label style={{ textAlign: 'center' }}>{a.gate === 'sample' ? 'Sample approvals: decisions stay on this phone' : 'Approvals from the mock server'}</Label>
          )}
        </View>
      )}
    </Screen>
  )
}
