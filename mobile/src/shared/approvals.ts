// kagent tool approvals, as the server's /api/approvals endpoints return them.
import { baseUrl } from './client'

export interface ApprovalTool {
  id: string
  callId?: string
  name: string
  args?: Record<string, unknown>
}

export interface PendingApproval {
  id: string
  namespace: string
  agent: string
  agentRef: string
  taskId: string
  contextId: string
  type: string
  hint?: string
  timestamp?: string
  ageSeconds?: number
  tools?: ApprovalTool[]
}

export interface ApprovalAuditEntry {
  id: string
  at: string
  actorSub: string
  actorName: string
  namespace: string
  agent: string
  agentRef: string
  taskId: string
  contextId?: string
  tools?: string[]
  decision: string
  reason?: string
  taskState?: string
  ok: boolean
  error?: string
}

export interface ApprovalsReply {
  configured: boolean
  approver: boolean
  approverGroup: string
  pending: PendingApproval[]
  audit: ApprovalAuditEntry[]
}

export interface AuthInfo {
  configured: boolean
  signedIn: boolean
  issuer?: string
  mobileClientId?: string
  approverGroup?: string
}

export class ApprovalError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

type Headers = Record<string, string>

async function call<T>(url: string, init: { method?: string; headers: Headers; body?: string }): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15000)
  let res: Response
  try {
    res = await fetch(url, { ...init, signal: ctrl.signal })
  } catch {
    throw new ApprovalError('The server could not be reached.', 0)
  } finally {
    clearTimeout(timer)
  }
  let body: unknown = null
  try { body = await res.json() } catch { /* not JSON */ }
  if (res.status < 200 || res.status >= 300) {
    const msg = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `The server answered ${res.status}.`
    throw new ApprovalError(msg, res.status)
  }
  return body as T
}

const auth = (token: string | null): Headers => (token ? { Authorization: `Bearer ${token}` } : {})

export async function fetchAuthInfo(serverUrl: string): Promise<AuthInfo> {
  return call<AuthInfo>(`${baseUrl(serverUrl)}/api/auth/me`, { headers: { Accept: 'application/json' } })
}

export async function fetchApprovals(serverUrl: string, token: string | null): Promise<ApprovalsReply> {
  const r = await call<Partial<ApprovalsReply>>(`${baseUrl(serverUrl)}/api/approvals`, { headers: { Accept: 'application/json', ...auth(token) } })
  return {
    configured: r.configured ?? true,
    approver: r.approver ?? true,
    approverGroup: r.approverGroup ?? 'solo-team-agent-creators',
    pending: r.pending ?? [],
    audit: r.audit ?? [],
  }
}

export interface Decision {
  item: PendingApproval
  approved: boolean
  reason?: string
}

/** The body POST /api/approvals/decision takes, one entry per tool call waiting on the task. */
export function decisionBody(d: Decision) {
  const reason = d.reason?.trim() ?? ''
  const tools = d.item.tools ?? []
  return {
    namespace: d.item.namespace,
    agent: d.item.agent,
    taskId: d.item.taskId,
    contextId: d.item.contextId,
    approvals: tools.map((t) => ({
      id: t.id,
      approved: d.approved,
      ...(!d.approved && reason ? { rejection_reason: reason } : {}),
    })),
    ...(reason ? { reason } : {}),
    tools: tools.map((t) => t.name),
  }
}

export async function sendDecision(serverUrl: string, token: string | null, d: Decision): Promise<ApprovalAuditEntry | null> {
  const r = await call<{ ok: boolean; audit?: ApprovalAuditEntry }>(`${baseUrl(serverUrl)}/api/approvals/decision`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...auth(token) },
    body: JSON.stringify(decisionBody(d)),
  })
  return r.audit ?? null
}

export const toolNames = (p: { tools?: { name: string }[] | string[] }): string =>
  (p.tools ?? []).map((t) => (typeof t === 'string' ? t : t.name)).join(', ') || 'tool'

/** "2 min ago" for a request or a decision. */
export function agoText(iso?: string, now = Date.now()): string {
  if (!iso) return ''
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' })
}

export const clockText = (iso?: string): string =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''

/** The approvals that were not pending at the last check. */
export function newlyArrived(seen: Set<string> | null, pending: PendingApproval[]): PendingApproval[] {
  if (seen === null) return []
  return pending.filter((p) => !seen.has(p.id))
}
