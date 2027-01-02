// Approvals on the phone: the pending list and history from the connected server,
// the Keycloak sign-in, and a local notification when a new approval appears.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { freshToken, loadSignIn, signIn as keycloakSignIn, signOut as keycloakSignOut, type SignIn } from './approvals-auth'
import { allowNotifications, raiseApproval, raiseReconnect } from './notify'
import {
  ApprovalError, fetchApprovals, fetchAuthInfo, newlyArrived, sendDecision,
  type ApprovalAuditEntry, type AuthInfo, type PendingApproval,
} from './shared/approvals'
import { baseUrl } from './shared/client'
import { useStore } from './state'

const POLL_MS = 10000

export interface ConnectorReconnect {
  id: string
  connector: string
  title: string
  consentUrl: string
  reason: string
}

/** Sample mode: made-up finance approvals held on the phone. Decisions change only this local state. */
function sampleApprovals(now = Date.now()): { pending: PendingApproval[]; audit: ApprovalAuditEntry[] } {
  const iso = (ms: number) => new Date(ms).toISOString()
  return {
    pending: [{
      id: 'payments/refund-assistant:sample-task-1', namespace: 'payments', agent: 'refund-assistant', agentRef: 'payments/refund-assistant',
      taskId: 'sample-task-1', contextId: 'sample-ctx-1', type: 'tool_approval_request',
      hint: 'Approval required before calling issue_refund on ledger-mcp.', timestamp: iso(now - 80000),
      tools: [{ id: 'sample-refund-1', callId: 'call_sample_refund_1', name: 'issue_refund', args: { ticket_id: 'SUP-4821', amount_gbp: 240, reason: 'Duplicate invoice charge' } }],
    }],
    audit: [
      { id: 'sample-audit-1', at: iso(now - 50000), actorSub: 'tom', actorName: 'Tom', namespace: 'payments', agent: 'invoice-triage', agentRef: 'payments/invoice-triage', taskId: 'sample-task-2', tools: ['transfer_funds'], decision: 'approved', ok: true },
      { id: 'sample-audit-2', at: iso(now - 150000), actorSub: 'tom', actorName: 'Tom', namespace: 'risk', agent: 'credit-analyst', agentRef: 'risk/credit-analyst', taskId: 'sample-task-3', tools: ['approve_credit_limit'], decision: 'rejected', reason: 'Credit check out of date, rerun it first', ok: true },
    ],
  }
}

/** Why the list cannot be shown, when it cannot. */
export type ApprovalsGate = 'loading' | 'sample' | 'no-server' | 'sign-in' | 'not-approver' | 'error' | 'ok'

interface ApprovalsStore {
  gate: ApprovalsGate
  error: string
  pending: PendingApproval[]
  audit: ApprovalAuditEntry[]
  group: string
  authInfo: AuthInfo | null
  signInName: string
  signedIn: boolean
  signingIn: boolean
  refresh: () => Promise<void>
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  decide: (item: PendingApproval, approved: boolean, reason?: string) => Promise<ApprovalAuditEntry | null>
  /** Ids decided on this phone, so a detail screen can say what happened. */
  decided: Record<string, ApprovalAuditEntry>
  reconnects: ConnectorReconnect[]
}

const Ctx = createContext<ApprovalsStore | null>(null)

export function ApprovalsProvider({ children }: { children: ReactNode }) {
  const { serverUrl, sampleData } = useStore()
  const [authInfo, setAuthInfo] = useState<AuthInfo | null>(null)
  const [signInState, setSignInState] = useState<SignIn | null>(null)
  const [loadedSignIn, setLoadedSignIn] = useState(false)
  const [pending, setPending] = useState<PendingApproval[]>([])
  const [audit, setAudit] = useState<ApprovalAuditEntry[]>([])
  const [group, setGroup] = useState('solo-team-agent-creators')
  const [gate, setGate] = useState<ApprovalsGate>('loading')
  const [error, setError] = useState('')
  const [signingIn, setSigningIn] = useState(false)
  const [decided, setDecided] = useState<Record<string, ApprovalAuditEntry>>({})
  const sample = useRef<{ pending: PendingApproval[]; audit: ApprovalAuditEntry[] } | null>(null)
  const sampleNoted = useRef(false)
  const seen = useRef<Set<string> | null>(null)
  const askedNotify = useRef(false)
  const [reconnects, setReconnects] = useState<ConnectorReconnect[]>([])
  const notedReconnects = useRef(new Set<string>())

  useEffect(() => {
    loadSignIn().then(setSignInState).finally(() => setLoadedSignIn(true))
  }, [])

  // A different server starts from nothing seen, so its first list raises no notification.
  useEffect(() => {
    seen.current = null
    setPending([])
    setAudit([])
    setAuthInfo(null)
  }, [serverUrl])

  const refresh = useCallback(async () => {
    if (sampleData) {
      if (!sample.current) sample.current = sampleApprovals()
      setPending(sample.current.pending)
      setAudit(sample.current.audit)
      setError('')
      setGate('sample')
      // Once per launch, a few seconds in, the sample's pending approval raises a notification,
      // so the notification and its tap-through can be shown without a live agent.
      if (!sampleNoted.current && sample.current.pending.length) {
        sampleNoted.current = true
        const first = sample.current.pending[0]
        setTimeout(() => {
          allowNotifications().catch(() => false).then((ok) => { if (ok) raiseApproval(first).catch(() => false) })
        }, 6000)
      }
      return
    }
    if (!serverUrl) {
      setGate('no-server')
      return
    }
    try {
      let info = authInfo
      if (!info) {
        info = await fetchAuthInfo(serverUrl).catch(() => ({ configured: false, signedIn: false }) as AuthInfo)
        setAuthInfo(info)
      }
      const fresh = await freshToken(signInState)
      if (signInState && !fresh.signIn) setSignInState(null)
      else if (fresh.signIn && fresh.signIn !== signInState) setSignInState(fresh.signIn)
      if (info.configured && !fresh.token) {
        setGate('sign-in')
        setPending([])
        return
      }
      const reply = await fetchApprovals(serverUrl, fresh.token)
      const arrived = newlyArrived(seen.current, reply.pending)
      seen.current = new Set(reply.pending.map((p) => p.id))
      setPending(reply.pending)
      setAudit(reply.audit)
      setGroup(reply.approverGroup)
      setError('')
      setGate('ok')
      if (arrived.length) {
        if (!askedNotify.current) {
          askedNotify.current = true
          await allowNotifications().catch(() => false)
        }
        for (const p of arrived) await raiseApproval(p).catch(() => false)
      }
    } catch (e) {
      const status = e instanceof ApprovalError ? e.status : 0
      if (status === 401) setGate('sign-in')
      else if (status === 403 && /membership|approver/i.test((e as Error).message)) {
        setGate('not-approver')
        setError((e as Error).message)
      } else {
        setGate('error')
        setError(e instanceof Error ? e.message : 'The server could not be reached.')
      }
    }
  }, [serverUrl, sampleData, authInfo, signInState])

  useEffect(() => {
    if (!loadedSignIn) return
    refresh()
    let timer: ReturnType<typeof setInterval> | null = setInterval(refresh, POLL_MS)
    const sub = AppState.addEventListener('change', (s) => {
      if (timer) clearInterval(timer)
      timer = null
      if (s === 'active') {
        refresh()
        timer = setInterval(refresh, POLL_MS)
      }
    })
    return () => {
      if (timer) clearInterval(timer)
      sub.remove()
    }
  }, [refresh, loadedSignIn])

  const signIn = useCallback(async () => {
    if (!authInfo?.issuer) {
      setError('This server does not offer Keycloak sign-in.')
      return
    }
    setSigningIn(true)
    try {
      const s = await keycloakSignIn(authInfo.issuer, authInfo.mobileClientId ?? 'agent-flow-mobile')
      if (s) setSignInState(s)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in failed.')
    } finally {
      setSigningIn(false)
    }
  }, [authInfo])

  const signOut = useCallback(async () => {
    await keycloakSignOut(signInState)
    setSignInState(null)
    seen.current = null
  }, [signInState])

  const decide = useCallback(async (item: PendingApproval, approved: boolean, reason?: string) => {
    if (sampleData && sample.current) {
      const note = reason?.trim() ?? ''
      const entry: ApprovalAuditEntry = {
        id: `sample-audit-${Date.now()}`, at: new Date().toISOString(), actorSub: 'sample', actorName: 'Tom (sample)',
        namespace: item.namespace, agent: item.agent, agentRef: item.agentRef, taskId: item.taskId, contextId: item.contextId,
        tools: (item.tools ?? []).map((t) => t.name), decision: approved ? 'approved' : 'rejected', reason: approved ? undefined : note || undefined, ok: true,
      }
      sample.current = { pending: sample.current.pending.filter((p) => p.id !== item.id), audit: [entry, ...sample.current.audit] }
      setDecided((d) => ({ ...d, [item.id]: entry }))
      setPending(sample.current.pending)
      setAudit(sample.current.audit)
      return entry
    }
    const fresh = await freshToken(signInState)
    const entry = await sendDecision(serverUrl, fresh.token, { item, approved, reason })
    if (entry) setDecided((d) => ({ ...d, [item.id]: entry }))
    setPending((list) => list.filter((p) => p.id !== item.id))
    await refresh()
    return entry
  }, [serverUrl, signInState, refresh, sampleData])


  useEffect(() => {
    if (!serverUrl) { setReconnects([]); return }
    let stop = false
    const load = async () => {
      try {
        const res = await fetch(baseUrl(serverUrl) + '/api/connectors/reconnects', { headers: { Accept: 'application/json' } })
        if (!res.ok) return
        const body = await res.json() as { items?: ConnectorReconnect[] }
        if (stop) return
        const items = Array.isArray(body.items) ? body.items : []
        setReconnects(items)
        for (const n of items) {
          if (notedReconnects.current.has(n.id)) continue
          notedReconnects.current.add(n.id)
          allowNotifications().catch(() => false).then((ok) => { if (ok) raiseReconnect(n).catch(() => false) })
        }
      } catch { /* the server may be offline */ }
    }
    load()
    const t = setInterval(load, POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [serverUrl])

  const value = useMemo<ApprovalsStore>(() => ({

    gate, error, pending, audit, group, authInfo,
    signInName: signInState?.name ?? '', signedIn: !!signInState, signingIn,
    refresh, signIn, signOut, decide, decided, reconnects,
  }), [gate, error, pending, audit, group, authInfo, signInState, signingIn, refresh, signIn, signOut, decide, decided, reconnects])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useApprovals(): ApprovalsStore {
  const s = useContext(Ctx)
  if (!s) throw new Error('useApprovals outside ApprovalsProvider')
  return s
}
