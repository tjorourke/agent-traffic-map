
/* ---------- Simulated: sample approvals for the finance sample fleet ----------
   In Simulated nothing is asked of the server. The sample holds one pending approval, one approved
   and one rejected with a reason, and Approve and Reject change only this local sample state. */
const SAMPLE_APPROVALS = { seeded: false, pending: [], audit: [], events: [] };
function approvalsSimulated() { return typeof mode === 'string' && mode === 'party'; }
function sampleClock(ms) { const d = new Date(ms); const z = n => String(n).padStart(2, '0'); return z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds()); }
function sampleApprovalEvent(agent, tool, decision, actor, reason, at) {
  const ok = decision === 'approved';
  return [sampleClock(at), agent, (ok ? 'Approval granted: ' : 'Approval rejected: ') + tool, (ok ? 'Approved by ' : 'Rejected by ') + actor + (reason ? ': ' + reason : ''), ok ? 0 : 1, 'kagent-hitl', tool];
}
function seedSampleApprovals() {
  if (SAMPLE_APPROVALS.seeded) return;
  const now = Date.now();
  const iso = ms => new Date(ms).toISOString();
  SAMPLE_APPROVALS.pending = [{
    id: 'finance/refund-assistant:sample-task-1', namespace: 'payments', agent: 'refund-assistant', agentRef: 'payments/refund-assistant',
    taskId: 'sample-task-1', contextId: 'sample-ctx-1', type: 'tool_approval_request',
    hint: 'Approval required before calling issue_refund on ledger-mcp.', timestamp: iso(now - 80000),
    tools: [{ id: 'sample-refund-1', callId: 'call_sample_refund_1', name: 'issue_refund', args: { ticket_id: 'SUP-4821', amount_gbp: 240, reason: 'Duplicate invoice charge' } }],
  }];
  SAMPLE_APPROVALS.audit = [
    { id: 'sample-audit-1', at: iso(now - 50000), actorSub: 'tom', actorName: 'Tom', namespace: 'payments', agent: 'invoice-triage', agentRef: 'payments/invoice-triage', taskId: 'sample-task-2', contextId: 'sample-ctx-2', tools: ['transfer_funds'], decision: 'approved', reason: '', taskState: 'TASK_STATE_COMPLETED', ok: true },
    { id: 'sample-audit-2', at: iso(now - 150000), actorSub: 'tom', actorName: 'Tom', namespace: 'risk', agent: 'credit-analyst', agentRef: 'risk/credit-analyst', taskId: 'sample-task-3', contextId: 'sample-ctx-3', tools: ['approve_credit_limit'], decision: 'rejected', reason: 'Credit check out of date, rerun it first', taskState: 'TASK_STATE_COMPLETED', ok: true },
  ];
  SAMPLE_APPROVALS.events = [
    sampleApprovalEvent('invoice-triage', 'transfer_funds', 'approved', 'Tom', '', now - 50000),
    sampleApprovalEvent('credit-analyst', 'approve_credit_limit', 'rejected', 'Tom', 'Credit check out of date, rerun it first', now - 150000),
  ];
  SAMPLE_APPROVALS.seeded = true;
}
function mergeSampleApprovalEvents() {
  if (!approvalsSimulated() || typeof EVENTS === 'undefined' || !Array.isArray(EVENTS)) return;
  const rest = EVENTS.filter(e => e[5] !== 'kagent-hitl');
  EVENTS = SAMPLE_APPROVALS.events.concat(rest);
}
function loadSampleApprovals() {
  seedSampleApprovals();
  APPROVALS.pending = SAMPLE_APPROVALS.pending.slice();
  APPROVALS.audit = SAMPLE_APPROVALS.audit.slice();
  APPROVALS.error = '';
  for (const p of APPROVALS.pending) {
    if (!APPROVALS.seenIds.has(p.id)) { APPROVALS.seenIds.add(p.id); APPROVALS.toastId = p.id; }
  }
  mergeSampleApprovalEvents();
  paintApprovalChip();
  renderApprovalToast();
}
function decideSampleApproval(item, approved, reason) {
  const now = Date.now();
  const tools = (item.tools || []).map(t => t.name);
  const entry = {
    id: 'sample-audit-' + now, at: new Date(now).toISOString(), actorSub: 'sample', actorName: 'Tom (sample)',
    namespace: item.namespace, agent: item.agent, agentRef: item.agentRef, taskId: item.taskId, contextId: item.contextId,
    tools, decision: approved ? 'approved' : 'rejected', reason: approved ? '' : reason, taskState: 'TASK_STATE_COMPLETED', ok: true,
  };
  SAMPLE_APPROVALS.pending = SAMPLE_APPROVALS.pending.filter(p => p.id !== item.id);
  SAMPLE_APPROVALS.audit = [entry, ...SAMPLE_APPROVALS.audit];
  SAMPLE_APPROVALS.events = [sampleApprovalEvent(item.agent, tools[0] || 'tool', entry.decision, entry.actorName, entry.reason, now), ...SAMPLE_APPROVALS.events];
  APPROVALS.pending = SAMPLE_APPROVALS.pending.slice();
  APPROVALS.audit = SAMPLE_APPROVALS.audit.slice();
  delete APPROVALS.reasons[item.id];
  if (APPROVALS.selectedId === item.id) APPROVALS.selectedId = (APPROVALS.pending[0] && APPROVALS.pending[0].id) || '';
  mergeSampleApprovalEvents();
}
/* ---------- kagent HITL Approvals (Web) ---------- */
const APPROVALS = {
  tab: 'pending', // 'pending' | 'history'
  selectedId: '',
  loading: false,
  pending: [],
  audit: [],
  error: '',
  busy: {},
  reasons: {},
  seenIds: new Set(),
  dismissedToastIds: new Set(),
  toastId: '',
  timer: null,
};

function fmtApprovalAge(ts, ageSeconds) {
  let sec = typeof ageSeconds === 'number' && ageSeconds >= 0 ? ageSeconds : null;
  if (sec === null && ts) {
    const d = new Date(ts);
    if (!isNaN(d.getTime())) sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  }
  if (sec === null) return '';
  if (sec < 60) return sec + 's ago';
  const m = Math.floor(sec / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

function fmtApprovalTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function matchAgentRecord(a, agentRef, agentName, nsName) {
  if (!a) return false;
  const name = String(a.name || a.id || '').toLowerCase();
  const ns = String(a.ns || a.namespace || '').toLowerCase();
  const pn = String(agentName || '').toLowerCase();
  const pns = String(nsName || '').toLowerCase();
  const pref = String(agentRef || '').toLowerCase();
  if (pref && (name === pref || (ns && ns + '/' + name === pref))) return true;
  if (pn && (name === pn || name.endsWith('/' + pn))) return !ns || !pns || ns === pns;
  return false;
}

function pendingApprovalsForAgent(a) {
  if (!a || !APPROVALS.pending.length) return [];
  return APPROVALS.pending.filter(p => matchAgentRecord(a, p.agentRef, p.agent, p.namespace));
}

function recentDecisionForAgent(a) {
  if (!a || !APPROVALS.audit.length) return null;
  const cutoff = Date.now() - 180000; // last 3 minutes
  for (const item of APPROVALS.audit) {
    const t = new Date(item.at).getTime();
    if (!isNaN(t) && t < cutoff) continue;
    if (matchAgentRecord(a, item.agentRef, item.agent, item.namespace)) return item;
  }
  return null;
}

/* Flow node marker: shows "Awaiting approval: <tool>" when paused, or recent decision pill when decided. */
function approvalBadgeMarkup(a, x0, y, nh) {
  const hits = pendingApprovalsForAgent(a);
  if (hits.length) {
    const first = hits[0];
    const toolName = (first.tools && first.tools[0] && first.tools[0].name) || 'tool';
    const rawLabel = hits.length > 1 ? 'Awaiting: ' + toolName + ' (+' + (hits.length - 1) + ')' : 'Awaiting: ' + toolName;
    const label = rawLabel.length > 28 ? rawLabel.slice(0, 27) + '…' : rawLabel;
    const w = Math.max(88, label.length * 6.1 + 22);
    const bx = 216;
    const by = y - 10;
    return '<g class="appr-node-pill waiting" data-approval-review="' + esc(first.id) + '" tabindex="0" role="button" aria-label="Awaiting approval for ' + esc(a.name) + ': ' + esc(toolName) + '">' +
      '<rect x="' + bx + '" y="' + by + '" width="' + w + '" height="20" rx="10" class="appr-pill-bg"/>' +
      '<circle cx="' + (bx + 10) + '" cy="' + y + '" r="3.5" class="appr-pill-dot"/>' +
      '<text x="' + (bx + 18) + '" y="' + (y + 3.6) + '" font-size="10.5" font-weight="700" class="appr-pill-txt">' + esc(label) + '</text></g>';
  }
  const dec = recentDecisionForAgent(a);
  if (dec) {
    const isOk = dec.decision === 'approved';
    const who = (dec.actorName || dec.actorSub || 'approver').split(' ')[0];
    const rawLabel = (isOk ? 'Approved' : 'Rejected') + ' · ' + who;
    const label = rawLabel.length > 24 ? rawLabel.slice(0, 23) + '…' : rawLabel;
    const w = Math.max(76, label.length * 6.1 + 22);
    const bx = 216;
    const by = y - 10;
    const cls = isOk ? 'approved' : 'rejected';
    return '<g class="appr-node-pill ' + cls + '" data-approval-history="' + esc(dec.agentRef) + '" tabindex="0" role="button" aria-label="' + esc(label) + '">' +
      '<rect x="' + bx + '" y="' + by + '" width="' + w + '" height="20" rx="10" class="appr-pill-bg ' + cls + '"/>' +
      '<circle cx="' + (bx + 10) + '" cy="' + y + '" r="3.5" class="appr-pill-dot ' + cls + '"/>' +
      '<text x="' + (bx + 18) + '" y="' + (y + 3.6) + '" font-size="10.5" font-weight="700" class="appr-pill-txt">' + esc(label) + '</text></g>';
  }
  return '';
}

/* Header notification bell + count, visible on every page. */
let CONNECTOR_RECONNECTS = [];
function approvalChip() {
  const count = APPROVALS.pending.length + CONNECTOR_RECONNECTS.length;
  const active = typeof view === 'string' && view === 'approvals';
  const cls = 'appr-btn glass' + (count > 0 ? ' has-pending' : '') + (active ? ' on' : '');
  const badge = count > 0 ? '<span class="appr-badge" aria-label="' + count + ' pending approvals">' + count + '</span>' : '';
  return '<button type="button" id="approvals-btn" class="' + cls + '" data-approvals-open aria-current="' + (active ? 'page' : 'false') + '" title="Tool approvals">' +
    '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2a4 4 0 0 0-4 4v2.6L2.8 10.7a.6.6 0 0 0 .5.9h9.4a.6.6 0 0 0 .5-.9L12 8.6V6a4 4 0 0 0-4-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><path d="M6.4 13.2a1.8 1.8 0 0 0 3.2 0" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>' +
    '<span>Approvals</span>' + badge + '</button>';
}

function paintApprovalChip() {
  const slot = document.getElementById('approvalslot');
  if (slot) slot.innerHTML = approvalChip();
}

/* Non-blocking arrival toast ("video-producer wants to run upload_video", with Review). */
function ensureApprovalToast() {
  let el = document.getElementById('approvals-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'approvals-toast';
    el.className = 'appr-toast glass';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

let approvalToastSpace = 0;
function approvalToastReserved() { return approvalToastSpace; }
function syncApprovalToastSpace() {
  const el = document.getElementById('approvals-toast'), root = document.documentElement;
  const space = el && !el.hidden ? Math.ceil(innerHeight - el.getBoundingClientRect().top + 6) : 0;
  if (space === approvalToastSpace) return;
  approvalToastSpace = space;
  root.classList.toggle('appr-toast-open', space > 0);
  root.style.setProperty('--appr-space', space + 'px');
  if (typeof fit === 'function') fit();
}
addEventListener('resize', () => syncApprovalToastSpace());
function renderApprovalToast() {
  paintApprovalToast();
  syncApprovalToastSpace();
}
function paintApprovalToast() {
  const el = ensureApprovalToast();
  const onApprovalsPage = typeof view === 'string' && view === 'approvals';
  const item = APPROVALS.pending.find(p => p.id === APPROVALS.toastId && !APPROVALS.dismissedToastIds.has(p.id))
    || APPROVALS.pending.find(p => !APPROVALS.dismissedToastIds.has(p.id));
  if (onApprovalsPage || !item) {
    el.hidden = true;
    return;
  }
  APPROVALS.toastId = item.id;
  const toolName = (item.tools && item.tools[0] && item.tools[0].name) || 'a tool';
  el.hidden = false;
  el.innerHTML =
    '<div class="appr-toast-dot" aria-hidden="true"></div>' +
    '<div class="appr-toast-copy">' +
      '<div class="appr-toast-title"><b>' + esc(item.agent) + '</b> wants to run <code>' + esc(toolName) + '</code></div>' +
      '<div class="appr-toast-sub">' + esc(item.namespace) + ' · ' + esc(fmtApprovalAge(item.timestamp, item.ageSeconds) || 'just now') + '</div>' +
    '</div>' +
    '<button type="button" class="appr-toast-review" data-approval-review="' + esc(item.id) + '">Review</button>' +
    '<button type="button" class="appr-toast-x" data-approval-toast-dismiss="' + esc(item.id) + '" aria-label="Dismiss notification">×</button>';
}

/* Dedicated Approvals page (full-stage Solo glass view). */
function approvalsPage() {
  if (approvalsSimulated() && !SAMPLE_APPROVALS.seeded) loadSampleApprovals();
  const blocked = approvalBlock();
  const pCount = blocked ? 0 : APPROVALS.pending.length;
  const hCount = blocked ? 0 : APPROVALS.audit.length;
  const sub = blocked
    ? (blocked.kind === 'group' ? 'Approvals are not available to this account.' : 'Sign in with Keycloak to see approvals.')
    : approvalsSimulated()
      ? (pCount ? pCount + ' sample tool ' + (pCount === 1 ? 'call' : 'calls') + ' waiting. ' : 'No sample tool calls waiting. ') + 'Showing all agents. Decisions change only this page’s sample data.'
      : pCount
        ? pCount + ' tool ' + (pCount === 1 ? 'call' : 'calls') + ' waiting for your sign-off across all agents. Decisions are sent with your Keycloak identity.'
        : 'No tool calls waiting right now for any agent. Decisions are sent with your Keycloak identity and logged in History.';
  const right =
    '<div class="row" style="gap:10px">' +
      '<div class="seg glass mini" role="tablist" aria-label="Approvals view">' +
        '<button type="button" role="tab" data-appr-tab="pending" aria-selected="' + (APPROVALS.tab === 'pending' ? 'true' : 'false') + '" class="' + (APPROVALS.tab === 'pending' ? 'on' : '') + '">Pending (' + pCount + ')</button>' +
        '<button type="button" role="tab" data-appr-tab="history" aria-selected="' + (APPROVALS.tab === 'history' ? 'true' : 'false') + '" class="' + (APPROVALS.tab === 'history' ? 'on' : '') + '">History (' + hCount + ')</button>' +
      '</div>' +
      '<button type="button" class="pill glass" data-approvals-refresh title="Refresh approvals">Refresh</button>' +
    '</div>';

  return topbar('Approvals') +
    title('Approvals', sub, right, 'approvals') +
    '<div class="abs appr-stage" id="appr-stage" style="left:32px;right:32px;top:172px;bottom:24px"></div>';
}

// The approvals queue covers every agent. The agent filter on the other pages
// does not apply here, so counts and the visible list always agree.
function approvalBlock() {
  if (approvalsSimulated()) return null;
  const a = typeof AUTH === 'object' && AUTH;
  if (!a || !a.configured) return null;
  if (!a.signedIn) return { kind: 'signin' };
  if (a.approvalSessionExpired) return { kind: 'expired' };
  if (!a.approver) return { kind: 'group' };
  return null;
}

function paintApprovalCounts() {
  const blocked = approvalBlock();
  const pendingBtn = document.querySelector('[data-appr-tab="pending"]');
  const histBtn = document.querySelector('[data-appr-tab="history"]');
  if (pendingBtn) pendingBtn.textContent = 'Pending (' + (blocked ? 0 : APPROVALS.pending.length) + ')';
  if (histBtn) histBtn.textContent = 'History (' + (blocked ? 0 : APPROVALS.audit.length) + ')';
}

let approvalAuthLoading = null;
async function refreshApprovalAuth() {
  if (!approvalAuthLoading) {
    approvalAuthLoading = (async () => {
      try {
        const r = await fetch('api/auth/me', { cache: 'no-store' });
        if (r.ok) {
          const next = await r.json();
          if (typeof AUTH !== 'undefined') AUTH = next;
        }
      } catch { /* keep the last known identity */ }
      finally { approvalAuthLoading = null; }
    })();
  }
  return approvalAuthLoading;
}

function renderApprovalsPageBody() {
  const host = document.getElementById('appr-stage');
  if (!host) return;

  const isAuth = typeof AUTH === 'object' && AUTH;
  const groupName = (isAuth && AUTH.approverGroup) || 'solo-team-agent-creators';

  const blocked = approvalBlock();
  if (blocked && blocked.kind !== 'group') {
    const expired = blocked.kind === 'expired';
    host.innerHTML =
      '<div class="appr-empty-card glass">' +
        '<h2>' + (expired ? 'Sign in again to review approvals' : 'Sign in to review approvals') + '</h2>' +
        '<p class="muted">' + (expired
          ? 'Your approval session has ended. Sign in again to load your Keycloak permissions.'
          : 'Approvals use your Keycloak identity and require membership in <code>' + esc(groupName) + '</code>.') + '</p>' +
        '<a class="appr-primary-btn" href="auth/login?return=' + encodeURIComponent(location.pathname + location.search) + '">Sign in with Keycloak</a>' +
      '</div>';
    return;
  }
  if (blocked) {
    host.innerHTML =
      '<div class="appr-empty-card glass">' +
        '<h2>Approver group required</h2>' +
        '<p class="muted">Signed in as <b>' + esc(AUTH.name) + '</b>, which is not a member of <code>' + esc(groupName) + '</code>.</p>' +
      '</div>';
    return;
  }

  let banner = APPROVALS.error ? '<div class="appr-err">' + esc(APPROVALS.error) + '</div>' : '';
  banner += connectorReconnectMarkup();

  if (APPROVALS.tab === 'history') {
    if (!APPROVALS.audit.length) {
      host.innerHTML = banner +
        '<div class="appr-empty-card glass">' +
          '<h2>No decisions recorded yet</h2>' +
          '<p class="muted">Approved and rejected tool calls appear here with who decided, when, and any reason given.</p>' +
        '</div>';
      return;
    }
    host.innerHTML = banner +
      '<div class="appr-history-wrap glass">' +
        '<table class="appr-table"><thead><tr><th>Decision</th><th>Agent</th><th>Tool</th><th>Decided by</th><th>Reason</th><th>Time</th></tr></thead><tbody>' +
        APPROVALS.audit.map(a => {
          const okCls = a.decision === 'approved' ? 'ok' : 'rej';
          return '<tr>' +
            '<td><span class="appr-audit-pill ' + okCls + '">' + esc(a.decision) + '</span></td>' +
            '<td><b>' + esc(a.agentRef) + '</b></td>' +
            '<td><code>' + esc((a.tools || []).join(', ') || 'tool') + '</code></td>' +
            '<td>' + esc(a.actorName || a.actorSub) + '</td>' +
            '<td>' + esc(a.reason || (a.error ? 'Error: ' + a.error : '-')) + '</td>' +
            '<td class="muted">' + esc(fmtApprovalTime(a.at)) + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table>' +
      '</div>';
    return;
  }

  // Pending tab: master-detail layout
  if (!APPROVALS.pending.length) {
    host.innerHTML = banner +
      '<div class="appr-empty-card glass">' +
        '<h2>All clear - no pending approvals</h2>' +
        '<p class="muted">When a kagent agent pauses on a tool marked <code>requireApproval</code>, it appears here and on the live traffic flow.</p>' +
        (APPROVALS.audit.length ? '<button type="button" class="appr-secondary-btn" data-appr-tab="history">View decision history (' + APPROVALS.audit.length + ')</button>' : '') +
      '</div>';
    return;
  }

  let sel = APPROVALS.pending.find(p => p.id === APPROVALS.selectedId) || APPROVALS.pending[0];
  APPROVALS.selectedId = sel.id;

  const listHtml = APPROVALS.pending.map(p => {
    const active = p.id === sel.id;
    const toolName = (p.tools && p.tools[0] && p.tools[0].name) || 'tool';
    const age = fmtApprovalAge(p.timestamp, p.ageSeconds);
    return '<button type="button" class="appr-list-item' + (active ? ' on' : '') + '" data-appr-select="' + esc(p.id) + '">' +
      '<div class="appr-list-top"><span class="appr-list-agent">' + esc(p.agent) + '</span><span class="appr-time">' + esc(age) + '</span></div>' +
      '<div class="appr-list-tool"><code>' + esc(toolName) + '</code><span class="appr-list-ns">' + esc(p.namespace) + '</span></div>' +
      (p.hint ? '<div class="appr-list-hint">' + esc(p.hint) + '</div>' : '') +
    '</button>';
  }).join('');

  const busy = !!APPROVALS.busy[sel.id];
  const reasonVal = APPROVALS.reasons[sel.id] || '';
  const primaryTool = (sel.tools && sel.tools[0] && sel.tools[0].name) || 'tool';
  const toolsHtml = (sel.tools || []).map(t => {
    const argsStr = t.args && Object.keys(t.args).length ? JSON.stringify(t.args, null, 2) : '{}';
    return '<div class="appr-tool">' +
      '<div class="appr-tool-head"><span class="appr-tool-name">' + esc(t.name) + '</span>' +
      (t.callId ? '<span class="appr-tool-id">' + esc(t.callId) + '</span>' : '') + '</div>' +
      '<pre class="appr-args">' + esc(argsStr) + '</pre>' +
    '</div>';
  }).join('');

  const flowStrip =
    '<div class="appr-flow-strip">' +
      '<div class="appr-flow-node agent"><span class="appr-flow-k">Agent</span><b>' + esc(sel.agentRef) + '</b></div>' +
      '<div class="appr-flow-arrow" aria-hidden="true">→</div>' +
      '<div class="appr-flow-node gate"><span class="appr-flow-k">kagent HITL</span><b>Awaiting approval</b></div>' +
      '<div class="appr-flow-arrow" aria-hidden="true">→</div>' +
      '<div class="appr-flow-node tool"><span class="appr-flow-k">Tool call</span><b>' + esc(primaryTool) + '</b></div>' +
      '<button type="button" class="appr-flow-link" data-appr-show-flow="' + esc(sel.agentRef) + '">Show on flow →</button>' +
    '</div>';

  const detailHtml =
    '<div class="appr-detail-head">' +
      '<div>' +
        '<div class="appr-detail-title">' + esc(sel.agentRef) + ' <span class="appr-pill-wait">Awaiting approval</span></div>' +
        '<div class="appr-detail-meta">Requested ' + esc(fmtApprovalAge(sel.timestamp, sel.ageSeconds) || fmtApprovalTime(sel.timestamp)) + ' · Task <code>' + esc(sel.taskId) + '</code></div>' +
      '</div>' +
    '</div>' +
    (sel.hint ? '<p class="appr-detail-hint">' + esc(sel.hint) + '</p>' : '') +
    flowStrip +
    '<div class="appr-tools-wrap">' + toolsHtml + '</div>' +
    '<div class="appr-decision-box">' +
      '<label class="appr-reason-lbl"><span>Reason (optional, sent to the agent on rejection and logged in History)</span>' +
      '<input type="text" class="appr-reason-in" data-approval-reason="' + esc(sel.id) + '" value="' + esc(reasonVal) + '" placeholder="Add a note or rejection reason..." ' + (busy ? 'disabled' : '') + '/></label>' +
      '<div class="appr-actions">' +
        '<button type="button" class="appr-approve-btn" data-approval-act="approve" data-approval-id="' + esc(sel.id) + '" ' + (busy ? 'disabled' : '') + '>' + (busy ? 'Sending...' : 'Approve tool call') + '</button>' +
        '<button type="button" class="appr-reject-btn" data-approval-act="reject" data-approval-id="' + esc(sel.id) + '" ' + (busy ? 'disabled' : '') + '>Reject</button>' +
      '</div>' +
    '</div>';

  host.innerHTML = banner +
    '<div class="appr-split">' +
      '<div class="appr-pane-list glass">' + listHtml + '</div>' +
      '<div class="appr-pane-detail glass">' + detailHtml + '</div>' +
    '</div>';
}

let approvalPageRefreshing = false;
function mountApprovalsPage() {
  renderApprovalsPageBody();
  const a = typeof AUTH === 'object' && AUTH;
  if (approvalsSimulated() || !a || !a.configured) {
    loadApprovals(true);
    return;
  }
  // Read the identity again: the server may have restarted since this page loaded.
  if (approvalPageRefreshing) return;
  approvalPageRefreshing = true;
  const before = JSON.stringify(AUTH);
  refreshApprovalAuth().then(async () => {
    approvalPageRefreshing = false;
    if (typeof view !== 'string' || view !== 'approvals') return;
    await loadApprovals(true);
    if (typeof view === 'string' && view === 'approvals' && before !== JSON.stringify(AUTH)) {
      const head = document.querySelector('#page > .pagehead');
      const fresh = document.createElement('template');
      fresh.innerHTML = approvalsPage();
      const next = fresh.content.querySelector('.pagehead');
      if (head && next) head.replaceWith(next);
      paintApprovalCounts();
      renderApprovalsPageBody();
    }
  });
}

function openApprovalsPage(selectId, tabName) {
  if (selectId) APPROVALS.selectedId = selectId;
  APPROVALS.tab = tabName || 'pending';
  if (typeof go === 'function') {
    go('approvals');
  } else if (typeof show === 'function') {
    show('approvals');
  }
  renderApprovalsPageBody();
  renderApprovalToast();
}

function refreshFlowAfterApproval() {
  if (typeof view === 'string' && view === 'overview') {
    if (typeof loadLive === 'function' && typeof mode === 'string' && mode === 'live') {
      loadLive(true);
    } else if (typeof show === 'function') {
      show('overview');
    }
  }
}

async function loadApprovals(silent) {
  if (approvalsSimulated()) { loadSampleApprovals(); return; }
  if (APPROVALS.loading) return;
  const isAuth = typeof AUTH === 'object' && AUTH;
  if (isAuth && AUTH.configured && (!AUTH.signedIn || !AUTH.approver)) {
    APPROVALS.pending = [];
    APPROVALS.audit = [];
    paintApprovalChip();
    renderApprovalToast();
    if (typeof view === 'string' && view === 'approvals') renderApprovalsPageBody();
    return;
  }
  APPROVALS.loading = true;
  if (!silent) APPROVALS.error = '';
  try {
    const r = await fetch('api/approvals', { cache: 'no-store' });
    if (r.status === 401 || r.status === 403 || r.status === 503) {
      if (!silent) {
        const j = await r.json().catch(() => ({}));
        APPROVALS.error = j.error || ('Approvals unavailable (' + r.status + ')');
      }
      APPROVALS.pending = [];
    } else if (r.ok) {
      const j = await r.json();
      const prevKey = APPROVALS.pending.map(p => p.id).join(',');
      APPROVALS.pending = Array.isArray(j.pending) ? j.pending : [];
      APPROVALS.audit = Array.isArray(j.audit) ? j.audit : [];
      APPROVALS.error = '';
      for (const p of APPROVALS.pending) {
        if (!APPROVALS.seenIds.has(p.id)) {
          APPROVALS.seenIds.add(p.id);
          APPROVALS.toastId = p.id;
        }
      }
      const nextKey = APPROVALS.pending.map(p => p.id).join(',');
      if (prevKey !== nextKey && typeof view === 'string' && view === 'overview' && typeof show === 'function') {
        show('overview');
      }
    }
  } catch (err) {
    if (!silent) APPROVALS.error = String(err.message || err);
  } finally {
    APPROVALS.loading = false;
    paintApprovalChip();
    renderApprovalToast();
    if (typeof view === 'string' && view === 'approvals') {
      // Update tab counts in title bar without losing focus
      paintApprovalCounts();
      renderApprovalsPageBody();
    }
  }
}

async function submitApprovalDecision(itemId, approved) {
  const item = APPROVALS.pending.find(p => p.id === itemId);
  if (!item || APPROVALS.busy[itemId]) return;
  const reason = (APPROVALS.reasons[itemId] || '').trim();
  APPROVALS.busy[itemId] = true;
  APPROVALS.error = '';
  renderApprovalsPageBody();
  if (approvalsSimulated()) {
    decideSampleApproval(item, approved, reason);
    delete APPROVALS.busy[itemId];
    paintApprovalChip();
    renderApprovalToast();
    if (typeof show === 'function') show(view);
    return;
  }

  const payload = {
    namespace: item.namespace,
    agent: item.agent,
    taskId: item.taskId,
    contextId: item.contextId,
    reason,
    tools: (item.tools || []).map(t => t.name),
    approvals: (item.tools && item.tools.length
      ? item.tools.map(t => ({ id: t.id || t.callId || 'tool', approved, rejection_reason: approved ? '' : reason }))
      : [{ id: item.taskId, approved, rejection_reason: approved ? '' : reason }]),
  };

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (typeof AUTH === 'object' && AUTH && AUTH.csrf) headers['X-CSRF-Token'] = AUTH.csrf;
    const r = await fetch('api/approvals/decision', { method: 'POST', headers, body: JSON.stringify(payload) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      APPROVALS.error = j.error || ('Request failed (' + r.status + ')');
    } else {
      delete APPROVALS.reasons[itemId];
      APPROVALS.pending = APPROVALS.pending.filter(p => p.id !== itemId);
      if (j.audit) APPROVALS.audit = [j.audit, ...APPROVALS.audit].slice(0, 200);
      if (APPROVALS.selectedId === itemId) APPROVALS.selectedId = (APPROVALS.pending[0] && APPROVALS.pending[0].id) || '';
      if (typeof loadLive === 'function' && typeof mode === 'string' && mode === 'live') loadLive(true);
    }
  } catch (err) {
    APPROVALS.error = String(err.message || err);
  } finally {
    delete APPROVALS.busy[itemId];
    paintApprovalChip();
    renderApprovalToast();
    if (typeof view === 'string' && view === 'approvals') {
      if (typeof show === 'function') show('approvals');
      else renderApprovalsPageBody();
    } else {
      refreshFlowAfterApproval();
    }
  }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-approvals-open], [data-approvals-refresh], [data-approval-review], [data-approval-history], [data-approval-toast-dismiss], [data-appr-tab], [data-appr-select], [data-approval-act], [data-appr-show-flow]');
  if (!t) return;
  if (t.hasAttribute('data-approvals-open')) {
    e.stopPropagation();
    openApprovalsPage();
    return;
  }
  if (t.hasAttribute('data-approvals-refresh')) {
    e.stopPropagation();
    if (!approvalsSimulated() && typeof AUTH === 'object' && AUTH && AUTH.configured) {
      refreshApprovalAuth().then(async () => { await loadApprovals(false); if (typeof view === 'string' && view === 'approvals') show('approvals'); });
    } else loadApprovals(false);
    return;
  }
  if (t.hasAttribute('data-approval-review')) {
    e.stopPropagation();
    openApprovalsPage(t.getAttribute('data-approval-review') || '', 'pending');
    return;
  }
  if (t.hasAttribute('data-approval-history')) {
    e.stopPropagation();
    openApprovalsPage('', 'history');
    return;
  }
  if (t.hasAttribute('data-approval-toast-dismiss')) {
    e.stopPropagation();
    const id = t.getAttribute('data-approval-toast-dismiss');
    if (id) APPROVALS.dismissedToastIds.add(id);
    renderApprovalToast();
    return;
  }
  if (t.hasAttribute('data-appr-tab')) {
    e.stopPropagation();
    APPROVALS.tab = t.getAttribute('data-appr-tab') || 'pending';
    if (typeof show === 'function') show('approvals');
    else renderApprovalsPageBody();
    return;
  }
  if (t.hasAttribute('data-appr-select')) {
    e.stopPropagation();
    APPROVALS.selectedId = t.getAttribute('data-appr-select') || '';
    renderApprovalsPageBody();
    return;
  }
  if (t.hasAttribute('data-appr-show-flow')) {
    e.stopPropagation();
    const agentRef = t.getAttribute('data-appr-show-flow') || '';
    if (typeof go === 'function') go('overview');
    else if (typeof show === 'function') show('overview');
    if (typeof setContext === 'function' && agentRef && typeof A === 'object' && A[agentRef]) {
      setContext(agentRef);
    }
    return;
  }
  if (t.hasAttribute('data-approval-act')) {
    e.stopPropagation();
    const id = t.getAttribute('data-approval-id');
    const act = t.getAttribute('data-approval-act');
    if (id) submitApprovalDecision(id, act === 'approve');
  }
});

document.addEventListener('input', (e) => {
  const inp = e.target.closest('[data-approval-reason]');
  if (!inp) return;
  APPROVALS.reasons[inp.getAttribute('data-approval-reason')] = inp.value;
});

setTimeout(() => {
  loadApprovals(true);
  if (!APPROVALS.timer) APPROVALS.timer = setInterval(() => loadApprovals(true), 8000);
}, 600);

// Live and Simulated keep separate approvals: reload when the mode changes.
(function watchApprovalMode() {
  let last = approvalsSimulated();
  setInterval(() => {
    const now = approvalsSimulated();
    if (now === last) { if (now) mergeSampleApprovalEvents(); return; }
    last = now;
    APPROVALS.pending = []; APPROVALS.audit = []; APPROVALS.seenIds = new Set(); APPROVALS.toastId = '';
    loadApprovals(true).then(() => { if (typeof show === 'function') show(view); });
  }, 1000);
})();

function connectorReconnectMarkup() {
  if (!CONNECTOR_RECONNECTS.length) return '';
  return '<div class="appr-reconnect glass" style="margin-bottom:12px;padding:14px 16px">' +
    CONNECTOR_RECONNECTS.map(function (n) {
      return '<div class="appr-reconnect-row" style="display:flex;align-items:center;justify-content:space-between;gap:12px">' +
        '<div><b>' + esc(n.title) + '</b><div class="muted">Sign in and consent yourself. This opens the connectors page.</div></div>' +
        '<a class="appr-primary-btn" target="_blank" rel="noopener" href="' + esc(n.consentUrl) + '">Reconnect</a>' +
      '</div>';
    }).join('') + '</div>';
}
async function loadConnectorReconnects() {
  try {
    const r = await fetch('/api/connectors/reconnects', { headers: { Accept: 'application/json' } });
    if (!r.ok) return;
    const body = await r.json();
    CONNECTOR_RECONNECTS = Array.isArray(body.items) ? body.items : [];
    paintApprovalChip();
    if (typeof view === 'string' && view === 'approvals') renderApprovalsPageBody();
  } catch (e) {}
}
loadConnectorReconnects();
setInterval(loadConnectorReconnects, 30000);
