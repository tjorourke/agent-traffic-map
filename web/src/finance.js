// Party Mode: a fixed finance story that runs only in the browser. Agents,
// traffic, slot use and counters are invented here. Nothing is sent to the
// server, recorded or mixed into live state.
export const SCALES = { 20: 10, 1000: 320, 10000: 3200 } // agents -> slots per background node
export const SLOTS = 10
const NS = 'fin-prod'
export const NODE = 'gvisor-node-01'
export const NODE_KEY = `${NS}/${NODE}`
export const EGRESS_POLICY = 'finance/approved-banks'

export const AGENTS = [
  'treasury-payments', 'invoice-auditor', 'portfolio-risk', 'fx-hedging', 'trade-compliance',
  'kyc-verifier', 'sanctions-checker', 'aml-screener', 'credit-underwriter', 'fraud-triage',
  'cash-forecaster', 'tax-withholding', 'wire-reconciler', 'margin-monitor', 'collateral-valuer',
  'settlement-router', 'dividend-processor', 'regulatory-reporter', 'vendor-onboarding', 'expense-approver',
]
export const FINANCE_INSTANCES = ['cluster-a', 'cluster-b']
// A suspended agent on the second instance has the same name as one on the first.
export const FINANCE_DUPLICATE = 'invoice-auditor@cluster-b'
export const FINANCE_DISPLAY_AGENTS = [...AGENTS, FINANCE_DUPLICATE]
export const financeInstance = (agent) => (agent === FINANCE_DUPLICATE || AGENTS.indexOf(agent) >= 10 ? 'cluster-b' : 'cluster-a')
export const financeAgentName = (agent) => agent.split('@')[0]

// The first five hold a slot when the loop opens; the rest queue in this order.
const OPENING = 5
// Their job ends with the turn: the snapshot expires and the actor reads Idle,
// so its next turn is a cold start rather than a resume.
const ONE_SHOT = new Set(['treasury-payments', 'invoice-auditor', 'trade-compliance', 'sanctions-checker', 'tax-withholding',
  'wire-reconciler', 'collateral-valuer', 'dividend-processor', 'vendor-onboarding', 'expense-approver'])
const EXPIRES_AFTER = 4 // later suspensions

const GATEWAY = {
  llm: 'finance-jwt, finance-prompt-guard, finance-token-budget, finance-rate-limit',
  mcp: 'finance-jwt, finance-tool-authz, finance-rate-limit', a2a: 'finance-jwt',
}
const POLICIES = [['finance-legacy-apikey', 'API key'], ['finance-jwt', 'JWT'], ['finance-tool-authz', 'Tool authorisation'], ['finance-bank-credential', 'Credential injection'],
  ['finance-prompt-guard', 'Prompt guard'], ['finance-rate-limit', 'Rate limit'], ['finance-token-budget', 'Budget']]
const MCP = ['stripe-ledger-mcp', 'swift-wire-mcp', 'bloomberg-feed-mcp', 'erp-ap-mcp', 'sanctions-api-mcp', 'fx-desk-mcp']
const LLM = ['model-large', 'model-small']
// The upstream credential the gateway adds on calls to the bank systems.
const INJECTED = {
  'stripe-ledger-mcp': { name: 'finance-bank-credential', scope: 'ledger:read payouts:write' },
  'swift-wire-mcp': { name: 'finance-bank-credential', scope: 'swift:confirmations swift:release' },
}

// Each agent's turn once it holds a slot: [kind, target, caption, more].
const idp = (caption) => ['identity', 'idp', caption || 'proves its workload identity']
const kc = () => ['identity', 'kc', 'signs in through OIDC']
const cred = (name = 'bank API token', scope = 'payments:read') => ['cred', '', 'gets a short-lived credential', { credential: { name, scope, ttl: '5 min' } }]
const mcp = (t, tool, caption, refused, more) => ['mcp', t, caption, { tool, refused, ...more }]
const llm = (t, caption, refused, more) => ['llm', t, caption, { refused, ...more }]
// The two agents the Part 7 audit is meant to catch: one carries its own API key
// past the gateway's identity and tool rules, the other skips the prompt guard.
const RAW_KEY = { apiKey: true }
const UNGUARDED = { unguarded: true }
const a2a = (t, task, caption) => ['a2a', t, caption, { method: 'message/send', task }]
const allow = (t, caption) => ['allow', t, caption]
const block = (t, caption, more) => ['block', t, caption, more]

const WORK = {
  'treasury-payments': [idp(), cred('bank API token', 'payments:write'), llm('model-large', 'plans the payment run'), mcp('stripe-ledger-mcp', 'payouts.list', 'reads approved payouts'), allow('api.bank.example.com', 'calls the approved bank')],
  'invoice-auditor': [idp(), mcp('erp-ap-mcp', 'invoices.check', 'checks invoices'), block('mixer.crypto.example.net', 'follows a hidden instruction')],
  'portfolio-risk': [kc(), mcp('bloomberg-feed-mcp', 'prices.read', 'reads prices'), llm('model-small', 'summarises exposure')],
  'fx-hedging': [idp(), mcp('fx-desk-mcp', 'hedge.quote', 'quotes a hedge'), mcp('bloomberg-feed-mcp', 'prices.stream', 'loops on prices', 'rate limit exceeded')],
  'trade-compliance': [idp(), mcp('sanctions-api-mcp', 'names.check', 'checks restricted names'), llm('model-large', 'writes a compliance note')],
  'kyc-verifier': [idp(), cred('identity check key', 'kyc:verify'), mcp('stripe-ledger-mcp', 'customers.read', 'checks the customer ledger'), allow('api.identity-check.example.com', 'runs an identity check')],
  'sanctions-checker': [idp(), mcp('sanctions-api-mcp', 'counterparties.screen', 'screens counterparties'), mcp('stripe-ledger-mcp', 'payouts.list', 'loops on the ledger', 'rate limit exceeded')],
  'aml-screener': [idp(), mcp('sanctions-api-mcp', 'transfers.screen', 'screens transfers'), mcp('fx-desk-mcp', 'trades.match', 'matches FX trades')],
  'credit-underwriter': [kc(), mcp('erp-ap-mcp', 'accounts.read', 'reads borrower accounts'), a2a('kyc-verifier', 'verify borrower identity', 'asks for a borrower re-check'), llm('model-small', 'scores the application')],
  'fraud-triage': [idp('proves a genuine identity'), a2a('aml-screener', 'screen linked transfers', 'asks to screen linked transfers'), llm('model-large', 'reads a poisoned case', 'prompt guard: injected instruction'),
    block('mixer.crypto.example.net', 'tries a crypto endpoint directly')],
  'cash-forecaster': [idp(), mcp('erp-ap-mcp', 'payables.due', 'reads payables due'), a2a('fx-hedging', 'hedge forecast exposure', 'asks to hedge the exposure'), llm('model-large', 'forecasts cash')],
  'tax-withholding': [kc(), mcp('erp-ap-mcp', 'invoices.read', 'reads invoices'), llm('model-large', 'calls a route with no prompt guard', undefined, UNGUARDED), block('model.example', 'tries the model provider directly', { bypass: 'llm' }), a2a('invoice-auditor', 'audit withholding batch', 'hands over the batch')],
  'wire-reconciler': [idp(), cred('SWIFT read token', 'swift:confirmations'), llm('model-large', 'plans the reconciliation'), mcp('swift-wire-mcp', 'confirmations.read', 'reads SWIFT confirmations'), allow('api.swift.example.com', 'calls the approved SWIFT endpoint')],
  'margin-monitor': [idp(), cred('market data key', 'prices:read'), mcp('bloomberg-feed-mcp', 'prices.read', 'reads live prices'), allow('api.marketdata.example.com', 'calls the market data service')],
  'collateral-valuer': [idp(), mcp('bloomberg-feed-mcp', 'collateral.value', 'values collateral'), llm('model-small', 'has spent its token budget', 'token budget exceeded')],
  'settlement-router': [idp(), cred('settlement token', 'swift:release'), mcp('swift-wire-mcp', 'settlement.release', 'releases a settlement'), allow('api.bank.example.com', 'calls the approved bank')],
  'dividend-processor': [kc(), mcp('stripe-ledger-mcp', 'dividends.post', 'posts dividends'), mcp('swift-wire-mcp', 'wire.send', 'asks for a tool it was never granted', 'tool authorisation denied')],
  'regulatory-reporter': [idp(), llm('model-large', 'drafts the return'), cred('filing key', 'returns:submit'), allow('filing.regulator.example.com', 'files with the regulator')],
  'vendor-onboarding': [kc(), mcp('sanctions-api-mcp', 'names.check', 'screens a new vendor'), block('paste.exfil.example.net', 'posts bank details to an unapproved site')],
  'expense-approver': [llm('model-small', 'checks a claim with a mounted API key', undefined, RAW_KEY), mcp('erp-ap-mcp', 'expenses.book', 'books it with that raw key', undefined, RAW_KEY)],
}

// The wave of demand that fills the node and drains it again. A number wakes
// that many agents, a negative number suspends them, 'evict' makes room on a
// full node. Three waves wake and suspend each agent exactly once.
const BIG = ['calm', 2, 2, 1, 'evict', 'evict', -2, -2, -1]
const WAVES = [...BIG, ...BIG, 'calm', 2, 2, 1, 'evict', -2, -2, -1]

function script() {
  const out = []
  const running = AGENTS.slice(0, OPENING)
  const queue = AGENTS.slice(OPENING)
  let n = 0; let extra = 0; let turn = 0
  const emit = (kind, agent, more = {}) => out.push({ kind, agent, ...more })
  const work = (agent, [kind, target, caption, more = {}], turnId) => emit(kind, agent, {
    target, turn: turnId, ...more,
    caption: `${financeAgentName(agent)} ${caption}`,
  })
  const wake = (count) => {
    const batch = queue.splice(0, count).map((agent) => ({ agent, turn: `turn-${turn++}` }))
    batch.forEach(({ agent, turn: t }) => { emit('wake', agent, { turn: t }); running.push(agent) })
    // Their steps interleave, so several paths are busy at once.
    const longest = Math.max(...batch.map((b) => WORK[b.agent].length))
    for (let i = 0; i < longest; i++) for (const b of batch) if (WORK[b.agent][i]) work(b.agent, WORK[b.agent][i], b.turn)
    // An agent that was already running does another piece of its work.
    const other = running[extra % Math.max(1, running.length - count)]
    const list = WORK[other].filter(([k]) => k === 'mcp' || k === 'llm')
    if (list.length) work(other, list[extra % list.length], `extra-${extra}`)
    extra++
  }
  const sleep = (list, between) => {
    list.forEach((agent) => emit('snapshot', agent, { turn: `pause-${n}-${agent}` }))
    between?.()
    list.forEach((agent) => emit('suspend', agent, { turn: `pause-${n}-${agent}` }))
    n++
  }
  // A quiet spell: the agents already holding a slot carry on working.
  const calm = () => {
    for (const agent of running.slice(-4)) {
      const list = WORK[agent].filter(([k]) => k !== 'a2a')
      work(agent, list[extra % list.length], `calm-${extra}`)
      extra++
    }
  }
  for (const w of WAVES) {
    if (w === 'calm') calm()
    else if (w === 'evict') { sleep(running.splice(0, 1).map((a) => { queue.push(a); return a })); wake(1) }
    else if (w < 0) sleep(running.splice(0, -w).map((a) => { queue.push(a); return a }))
    else wake(w)
  }
  return out
}

// The lifecycle of every agent and the slot allocation after every step.
function simulate(list, start, base) {
  let slots = [...start.slots]
  let life = { ...start.life }
  let gone = [...start.gone] // one-shot agents still holding a snapshot, oldest first
  const at = (i) => new Date(base + i * 2000).toISOString()
  const states = []
  list.forEach((s, i) => {
    const set = (agent, state, more = {}) => { life = { ...life, [agent]: { state, since: at(i), snapshotAt: life[agent]?.snapshotAt, ...more } } }
    if (s.kind === 'wake') {
      s.how = life[s.agent].state === 'Suspended' ? 'Resuming' : 'Starting'
      set(s.agent, s.how)
      slots = [...slots]
      slots[slots.indexOf(null)] = s.agent
      gone = gone.filter((g) => g.agent !== s.agent)
    } else if (s.kind === 'snapshot') {
      set(s.agent, 'Snapshotting')
    } else if (s.kind === 'suspend') {
      set(s.agent, 'Suspended', { snapshotAt: at(i) })
      slots = slots.map((a) => (a === s.agent ? null : a))
      gone = gone.map((g) => ({ ...g, age: g.age + 1 }))
      if (ONE_SHOT.has(s.agent)) gone.push({ agent: s.agent, age: 0 })
      for (const g of gone.filter((x) => x.age >= EXPIRES_AFTER)) set(g.agent, 'Idle', { snapshotAt: null })
      gone = gone.filter((g) => g.age < EXPIRES_AFTER)
    } else if (life[s.agent].state === 'Starting' || life[s.agent].state === 'Resuming') {
      set(s.agent, 'Running')
    }
    states.push({ slots, life, gone })
  })
  return states
}

export function financeSteps(base) {
  const list = script()
  const opening = {
    slots: Array.from({ length: SLOTS }, (_, i) => (i < OPENING ? AGENTS[i] : null)),
    life: Object.fromEntries(AGENTS.map((a, i) => [a, { state: i < OPENING ? 'Running' : 'Idle', since: new Date(base - 60000).toISOString() }])),
    gone: [],
  }
  // The loop ends where it starts, so one dry run gives the opening snapshots.
  const end = simulate(list, opening, base).at(-1)
  const sims = simulate(list, {
    ...end, life: Object.fromEntries(Object.entries(end.life).map(([k, v]) => [k, { ...v, since: new Date(base - 30000).toISOString(), snapshotAt: v.state === 'Suspended' ? new Date(base - 30000).toISOString() : null }])),
  }, base)

  return list.map((s, i) => {
    const { kind, agent, target, refused } = s
    const me = `agent:${agent}`
    const e = {
      id: `party-${i}`, traceId: `party-${s.turn}`, ts: new Date(base + i * 2000).toISOString(), actor: agent, target,
      verdict: 'allow', policy: '', latencyMs: 0, tokens: 0, source: 'party',
    }
    let points; let caption = s.caption; let story; let durMs = null
    if (kind === 'wake' || kind === 'snapshot' || kind === 'suspend') {
      const lifecycle = kind === 'wake' ? s.how.toLowerCase() : kind === 'snapshot' ? 'snapshotting' : 'suspended'
      caption = {
        starting: `${agent} starts in a free slot`,
        resuming: `${agent} resumes from its snapshot`,
        snapshotting: `${agent} is idle and being snapshotted`,
        suspended: `${agent} is suspended and its slot is free`,
      }[lifecycle]
      Object.assign(e, { flowType: 'substrate', stage: 'substrate', hop: 'substrate', target: NODE_KEY, atespace: NS, verdict: 'info', lifecycle })
      points = kind === 'wake' ? [`tray:${NODE_KEY}`, me] : [me, `tray:${NODE_KEY}`]
      story = kind === 'wake' ? s.how : kind === 'snapshot' ? 'Snapshot' : 'Suspend'
      durMs = 2400 // a transition stays on screen long enough to point at
    } else if (kind === 'identity') {
      const issuer = target === 'kc' ? 'sign-in-issuer' : 'workload-issuer'
      Object.assign(e, { flowType: 'identity', stage: 'identity', hop: 'agent>identity', issuer, issuerType: target === 'kc' ? 'signin' : 'workload', policy: 'workload identity',
        target: target === 'kc' ? 'sign-in-issuer' : 'workload-issuer', identity: target === 'kc' ? `service-account-${agent}` : `spiffe://fin-prod/agent/${agent}` })
      points = [me, target]
      story = 'Identity'
    } else if (kind === 'cred') {
      Object.assign(e, { flowType: 'cred', stage: 'identity', hop: 'agent>identity', target: 'k8s-credential-provider', credential: s.credential })
      points = [me, 'provider']
      story = 'Identity'
    } else if (kind === 'allow' || kind === 'block') {
      Object.assign(e, { flowType: kind === 'allow' ? 'egress_allow' : 'egress_block', stage: 'egress', hop: 'sandbox>egress', external: true, verdict: kind, policy: EGRESS_POLICY,
        latencyMs: kind === 'allow' ? 60 + ((i * 53) % 200) : 1,
        reason: kind === 'allow' ? 'host is in the allow list' : `host is not in the ${EGRESS_POLICY} allow list` })
      if (s.bypass) e.bypass = s.bypass
      points = [me, kind, ...(kind === 'allow' ? ['ext'] : [])]
      story = 'Egress'
    } else {
      Object.assign(e, { flowType: kind, stage: kind === 'a2a' ? 'services' : 'gateway', hop: `agent>${kind}`, policy: GATEWAY[kind], latencyMs: 40 + ((i * 137) % 600) })
      e.auth = s.apiKey ? 'API key' : 'JWT'
      if (s.apiKey) e.policy = kind === 'llm' ? 'finance-legacy-apikey, finance-prompt-guard, finance-token-budget' : 'finance-legacy-apikey'
      if (s.unguarded) { e.policy = 'finance-jwt, finance-token-budget, finance-rate-limit'; e.unguarded = true }
      e.atespace = NS
      if (kind === 'llm') {
        // Invented usage: a long prompt, a shorter answer, heavier for some agents. A refused call uses none.
        e.inputTokens = refused ? 0 : 1800 + ((AGENTS.indexOf(agent) * 7) % 11) * 420 + ((i * 173) % 900)
        e.outputTokens = refused ? 0 : 180 + ((i * 97) % 640)
        e.tokens = e.inputTokens + e.outputTokens; e.model = target
        e.guardrail = /guard/.test(refused || '') ? 'reject' : s.unguarded || refused ? '' : 'passed'
      }
      if (kind === 'mcp') {
        e.tool = s.tool
        if (INJECTED[target] && !refused && !s.apiKey) { e.credential = INJECTED[target]; e.policy += ', finance-bank-credential' }
      }
      if (kind === 'a2a') { e.method = s.method; e.task = s.task }
      if (refused) Object.assign(e, { verdict: 'block', reason: refused })
      const guarded = refused ? /rate|budget|guard/.test(refused) : kind === 'llm' && !s.unguarded
      points = [me, 'auth', ...(guarded ? ['guard'] : []), ...(refused ? [] : [`${kind}:${target}`])]
      story = 'agentgateway'
    }
    e.detail = `simulated: ${refused || caption}`
    if (refused) e.reason = refused
    return {
      key: e.id, chapter: e.traceId, story, agent, ts: e.ts, points, caption, events: [e], spanIds: [], sim: sims[i],
      outcome: e.lifecycle ? 'lifecycle' : e.verdict === 'block' ? 'blocked' : 'ok', durMs: durMs || e.latencyMs || null,
    }
  })
}

const HOLDS_SLOT = new Set(['Starting', 'Resuming', 'Running', 'Snapshotting'])

const PARTY_POSTURE = {
  exposures: [{ namespace: NS, name: 'expense-approver', role: 'agent', source: 'Pod template, simulated', via: 'env ERP_API_KEY' }],
  checked: ['pods', 'agents', 'harnesses', 'agenttemplates', 'modelconfigs'], unread: [],
  synced: { egresspolicies: true, entegresspolicies: true, policies: true, entpolicies: true },
}

// The loop ends where it starts, so the loop before this one is real history:
// Party opens with every agent already having a past.
export function priorEvents(steps) {
  const span = steps.length * 2000
  const listed = new Set() // one tools/list per agent and server, as an MCP client does on connect
  return steps.flatMap((s) => s.events.flatMap((e) => {
    const past = { ...e, id: `prior-${e.id}`, traceId: `prior-${e.traceId}`, ts: new Date(new Date(e.ts).getTime() - span).toISOString() }
    const key = `${e.actor}>${e.target}`
    if (e.flowType !== 'mcp' || e.verdict !== 'allow' || listed.has(key)) return [past]
    listed.add(key)
    return [{ ...past, id: `${past.id}-list`, tool: '', detail: 'tools/list', reason: '', credential: '' }, past]
  }))
}

export function financeSnapshot(scale, steps, index) {
  const capacity = SCALES[scale] ? scale : 20
  const current = steps[index]
  const { slots, life } = current.sim
  const named = AGENTS.map((name) => {
    const slot = slots.indexOf(name)
    const { state, since, snapshotAt } = life[name]
    return { name, story: true, instance: financeInstance(name), issuer: 'https://' + financeInstance(name) + '.idp.example.com', serviceAccount: name, spiffe: name === 'expense-approver' ? '' : `spiffe://fin-prod/agent/${name}`, namespace: NS, pool: NODE_KEY, state, since, snapshotAt, slot: slot >= 0 ? slot + 1 : null, progress: 100, sandboxes: slot >= 0 ? 1 : 0, running: slot >= 0 ? 1 : 0, lastSeen: current.ts }
  })
  // Larger scales add background nodes; the story stays on the ten-slot node.
  const perNode = SCALES[capacity]
  const nodes = capacity > 20 ? ['gvisor-node-02', 'gvisor-node-03', 'gvisor-node-04'] : []
  const background = Array.from({ length: capacity - AGENTS.length }, (_, i) => {
    const busy = (i * 7) % 11 < 4 // part full, spread over the three nodes
    return { name: `settlement-worker-${String(i + 1).padStart(String(capacity).length, '0')}`, namespace: NS, pool: `${NS}/${nodes[i % nodes.length]}`, state: busy ? 'Running' : 'Idle', progress: 100, sandboxes: busy ? 1 : 0, running: busy ? 1 : 0, lastSeen: current.ts }
  })
  const tray = (name, size, held, extra = {}) => {
    const cells = new Uint8Array(size)
    cells.fill(1, 0, Math.min(size, held))
    const res = (total) => ({ known: true, capacity: total, used: Math.round((total * Math.min(size, held)) / size), free: total - Math.round((total * Math.min(size, held)) / size) })
    return {
      namespace: NS, name, runtime: 'gvisor', replicas: 1, ready: 1,
      slots: { known: true, capacity: size, used: Math.min(size, held), free: size - Math.min(size, held) },
      cpuMillicores: res(16000), memoryBytes: res(64 * 2 ** 30),
      cells, using: [], recent: [], recentTotal: 0, hiddenInUse: 0, workers: [], boundAgents: [], ...extra,
    }
  }
  const held = slots.filter(Boolean).length
  const of = (...states) => AGENTS.filter((a) => states.includes(life[a].state))
  const counts = {
    running: of('Running').length, transitional: of('Starting', 'Resuming', 'Snapshotting').length,
    suspended: of('Suspended').length, idle: of('Idle').length, free: SLOTS - held, slots: SLOTS,
  }
  const trays = [
    tray(NODE, SLOTS, held, { slotList: slots, slotStates: slots.map((a) => (a ? life[a].state : '')), counts }),
    ...nodes.map((n) => tray(n, perNode, background.filter((a) => a.sandboxes && a.pool === `${NS}/${n}`).length)),
  ]
  const used = trays.reduce((n, p) => n + p.slots.used, 0)
  const total = trays.reduce((n, p) => n + p.slots.capacity, 0)
  return {
    cluster: 'simulated', party: true, counts, posture: PARTY_POSTURE, pools: trays, agents: [...named, ...background], pods: [], egressPolicies: [EGRESS_POLICY], sources: {},
    mcpServers: MCP.map((name) => ({ name, policies: ['finance-jwt', 'finance-tool-authz', ...(INJECTED[name] ? ['finance-bank-credential'] : [])] })),
    llmBackends: LLM.map((name) => ({ name, policies: ['finance-jwt', 'finance-prompt-guard', 'finance-token-budget'] })),
    policies: POLICIES.map(([name, category]) => ({ name, category, scope: [] })),
    kpis: { activeSandboxes: used, totalSandboxes: capacity, capacityLeft: total - used, capacityTotal: total, requestsPerMin: null, egressBlocked: null },
  }
}

// Slots held on the story node at each of the last `count` steps, for the sparkline.
export const pressureHistory = (steps, index, count = 40) => Array.from({ length: count }, (_, i) => {
  const s = steps[(index - count + 1 + i + steps.length) % steps.length]
  return Object.values(s.sim.life).filter((l) => HOLDS_SLOT.has(l.state)).length / SLOTS
})
