window.SAMPLE={
  "id": "t2-zoom",
  "title": "One agentgateway",
  "sample": true,
  "boundaries": [
    {
      "id": "prod",
      "name": "Sample environment",
      "kind": "cluster"
    },
    {
      "id": "saas",
      "name": "SaaS and providers",
      "kind": "saas"
    }
  ],
  "gateways": [
    {
      "id": "gw-a",
      "name": "agentgateway",
      "kind": "in-cluster",
      "boundary": "prod",
      "policies": [
        {
          "name": "jwt-auth",
          "type": "auth",
          "stat": "176 ok"
        },
        {
          "name": "provider-keys",
          "type": "keys",
          "stat": "2 held"
        },
        {
          "name": "credential-inject",
          "type": "credential",
          "stat": "56 added"
        },
        {
          "name": "tool-authz",
          "type": "authz",
          "stat": ""
        },
        {
          "name": "prompt-guard",
          "type": "guardrail",
          "stat": "0 flagged"
        },
        {
          "name": "rate-limit",
          "type": "limit",
          "stat": "0 limited"
        },
        {
          "name": "token-budget",
          "type": "limit",
          "stat": "63%"
        },
        {
          "name": "model-routing",
          "type": "routing",
          "stat": "2 aliases"
        }
      ],
      "discoveredVia": {
        "method": "gateway-api",
        "detail": "Gateway API"
      }
    }
  ],
  "agents": [
    {
      "id": "invoice-triage",
      "name": "invoice-triage",
      "namespace": "payments",
      "boundary": "prod",
      "runtime": "kagent",
      "issuer": "https://cluster-a.idp.example.com",
      "instance": "cluster-a"
    },
    {
      "id": "refund-assistant",
      "name": "refund-assistant",
      "namespace": "payments",
      "boundary": "prod",
      "runtime": "kagent",
      "issuer": "https://cluster-a.idp.example.com",
      "instance": "cluster-a"
    },
    {
      "id": "credit-analyst",
      "name": "credit-analyst",
      "namespace": "risk",
      "boundary": "prod",
      "runtime": "LangGraph",
      "issuer": "https://cluster-a.idp.example.com",
      "instance": "cluster-a"
    },
    {
      "id": "fraud-screener",
      "name": "fraud-screener",
      "namespace": "risk",
      "boundary": "prod",
      "runtime": "Agent Substrate",
      "issuer": "https://cluster-b.idp.example.com",
      "instance": "cluster-b"
    },
    {
      "id": "ticket-router",
      "name": "ticket-router",
      "namespace": "support",
      "boundary": "prod",
      "runtime": "CrewAI",
      "issuer": "https://cluster-b.idp.example.com",
      "instance": "cluster-b"
    },
    {
      "id": "invoice-triage@cluster-b",
      "name": "invoice-triage",
      "namespace": "payments",
      "boundary": "prod",
      "runtime": "kagent",
      "issuer": "https://cluster-b.idp.example.com",
      "instance": "cluster-b"
    }
  ],
  "destinations": [
    {
      "id": "llm-a",
      "name": "LLM provider A",
      "type": "llm",
      "boundary": "saas",
      "alias": "chat-default",
      "model": "model-large"
    },
    {
      "id": "llm-b",
      "name": "LLM provider B",
      "type": "llm",
      "boundary": "saas",
      "alias": "fast",
      "model": "model-small"
    },
    {
      "id": "ledger-mcp",
      "name": "ledger-mcp",
      "type": "mcp",
      "boundary": "prod"
    },
    {
      "id": "crm-mcp",
      "name": "crm-mcp",
      "type": "mcp",
      "boundary": "prod"
    },
    {
      "id": "github-mcp",
      "name": "github-mcp",
      "type": "mcp",
      "boundary": "saas"
    },
    {
      "id": "egress-tax.example.net",
      "name": "tax.example.net",
      "type": "egress",
      "boundary": "external"
    },
    {
      "id": "egress-paste.example.net",
      "name": "paste.example.net",
      "type": "egress",
      "boundary": "external"
    }
  ],
  "expectations": [
    {
      "type": "llm",
      "from": "prod",
      "via": [
        "gw-a"
      ]
    },
    {
      "type": "mcp",
      "from": "prod",
      "via": [
        "gw-a"
      ]
    }
  ],
  "routes": [
    {
      "agent": "invoice-triage",
      "to": "ledger-mcp",
      "item": "create_invoice",
      "calls": 9,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "invoice-triage",
      "to": "ledger-mcp",
      "item": "get_balance",
      "calls": 6,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "invoice-triage",
      "to": "ledger-mcp",
      "item": "list_transactions",
      "calls": 3,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "invoice-triage",
      "to": "github-mcp",
      "item": "create_issue",
      "calls": 4,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "invoice-triage",
      "to": "llm-a",
      "item": "model-large",
      "calls": 34,
      "via": [
        "gw-a"
      ],
      "ask": "chat-default"
    },
    {
      "agent": "refund-assistant",
      "to": "llm-b",
      "item": "model-small",
      "calls": 12,
      "via": [
        "gw-a"
      ],
      "ask": "fast"
    },
    {
      "agent": "refund-assistant",
      "to": "ledger-mcp",
      "item": "issue_refund",
      "calls": 6,
      "via": [
        "gw-a"
      ],
      "denied": {
        "at": "gw-a",
        "policy": "tool-authz"
      }
    },
    {
      "agent": "refund-assistant",
      "to": "github-mcp",
      "item": "create_issue",
      "calls": 2,
      "via": [
        "gw-a"
      ],
      "denied": {
        "at": "gw-a",
        "policy": "tool-authz"
      }
    },
    {
      "agent": "credit-analyst",
      "to": "llm-a",
      "item": "model-large",
      "calls": 12,
      "via": [
        "gw-a"
      ],
      "ask": "chat-default"
    },
    {
      "agent": "credit-analyst",
      "to": "llm-a",
      "item": "model-reasoning",
      "calls": 10,
      "via": [
        "gw-a"
      ],
      "ask": "model-reasoning"
    },
    {
      "agent": "credit-analyst",
      "to": "llm-a",
      "item": "model-large",
      "calls": 3,
      "via": [],
      "ask": "model-large"
    },
    {
      "agent": "credit-analyst",
      "to": "crm-mcp",
      "item": "get_account",
      "calls": 6,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "credit-analyst",
      "to": "crm-mcp",
      "item": "search_contacts",
      "calls": 3,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "credit-analyst",
      "to": "github-mcp",
      "item": "search_code",
      "calls": 2,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "credit-analyst",
      "to": "github-mcp",
      "item": "create_issue",
      "calls": 3,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "fraud-screener",
      "to": "llm-b",
      "item": "model-small",
      "calls": 28,
      "via": [
        "gw-a"
      ],
      "ask": "fast",
      "denied": {
        "at": "gw-a",
        "policy": "token-budget"
      }
    },
    {
      "agent": "fraud-screener",
      "to": "ledger-mcp",
      "item": "post_journal",
      "calls": 4,
      "via": [
        "gw-a"
      ],
      "denied": {
        "at": "gw-a",
        "policy": "tool-authz"
      }
    },
    {
      "agent": "fraud-screener",
      "to": "crm-mcp",
      "item": "get_account",
      "calls": 5,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "ticket-router",
      "to": "github-mcp",
      "item": "search_issues",
      "calls": 8,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "ticket-router",
      "to": "github-mcp",
      "item": "create_issue",
      "calls": 4,
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "ticket-router",
      "to": "github-mcp",
      "item": "add_comment",
      "calls": 3,
      "cred": "none",
      "via": [
        "gw-a"
      ]
    },
    {
      "agent": "ticket-router",
      "to": "llm-b",
      "item": "model-small",
      "calls": 7,
      "via": [
        "gw-a"
      ],
      "ask": "fast"
    },
    {
      "agent": "ticket-router",
      "to": "egress-tax.example.net",
      "kind": "egress",
      "item": "tax.example.net",
      "calls": 5,
      "via": [],
      "cred": "injected",
      "credSource": "Secret"
    },
    {
      "agent": "fraud-screener",
      "to": "egress-paste.example.net",
      "kind": "egress",
      "item": "paste.example.net",
      "calls": 3,
      "via": [],
      "cred": "none",
      "denied": {
        "at": "egress",
        "policy": "atenet-egress"
      }
    },
    {
      "agent": "invoice-triage@cluster-b",
      "to": "llm-b",
      "item": "model-small",
      "calls": 6,
      "via": [
        "gw-a"
      ],
      "ask": "fast",
      "cred": "injected",
      "credSource": "actor JWT"
    }
  ],
  "tools": {
    "ledger-mcp": [
      "get_balance",
      "create_invoice",
      "list_transactions",
      "post_journal",
      "issue_refund"
    ],
    "crm-mcp": [
      "get_account",
      "search_contacts",
      "update_contact"
    ],
    "github-mcp": [
      "search_issues",
      "create_issue",
      "add_comment",
      "search_code",
      "open_pull_request",
      "merge_pull_request"
    ]
  },
  "models": {
    "llm-a": [
      "model-large",
      "model-reasoning"
    ],
    "llm-b": [
      "model-small",
      "model-medium"
    ]
  },
  "aliases": {
    "chat-default": "model-large",
    "fast": "model-small"
  },
  "a2a": [
    {
      "agent": "credit-analyst",
      "to": "kyc-agent",
      "item": "verify_customer",
      "calls": 5,
      "via": [
        "gw-a"
      ]
    }
  ]
};

/* ---------- Round 5: full tool lists, extra allowed traffic, fleet generator and Substrate worker pools.
   All invented sample data, generated from fixed seeds so it is the same on every load. ---------- */
(() => {
const S = window.SAMPLE;
const words = s => s.trim().split(/\s+/);
S.tools['ledger-mcp'].push(...words('get_invoice list_invoices void_invoice get_account_ledger list_accounts create_account reconcile_batch get_statement export_ledger list_payments schedule_payment cancel_payment get_fx_rate close_period approve_journal'));
S.tools['crm-mcp'].push(...words('get_contact create_contact delete_contact get_opportunity list_opportunities update_opportunity log_activity list_activities create_case get_case update_case merge_accounts export_contacts list_accounts'));
S.tools['github-mcp'].push(...words('get_issue list_issues update_issue close_issue add_labels assign_issue get_pull_request list_pull_requests review_pull_request list_commits get_commit get_file_contents create_or_update_file delete_file create_branch delete_branch list_branches search_repositories get_repository create_repository fork_repository list_workflows run_workflow get_workflow_run list_releases create_release search_users list_notifications'));

// Extra allowed traffic for the five sample agents. Only agent and server pairs that already exist; no new denials.
const MORE = {
  'invoice-triage': { 'ledger-mcp': 'get_invoice:5 list_invoices:4 get_fx_rate:2 get_statement:1', 'github-mcp': 'get_issue:2 list_issues:1' },
  'refund-assistant': { 'ledger-mcp': 'get_invoice:3 list_payments:2', 'github-mcp': 'list_issues:2' },
  'credit-analyst': { 'crm-mcp': 'get_contact:4 list_opportunities:3 get_opportunity:2 log_activity:1', 'github-mcp': 'get_file_contents:3 list_commits:2' },
  'fraud-screener': { 'crm-mcp': 'get_contact:3 list_activities:2', 'ledger-mcp': 'list_transactions:4 get_account_ledger:2' },
  'ticket-router': { 'github-mcp': 'get_issue:6 list_issues:4 update_issue:3 add_labels:3 assign_issue:2 close_issue:1' },
};
for (const [agent, m] of Object.entries(MORE)) for (const [to, l] of Object.entries(m)) for (const x of words(l)) {
  const [item, calls] = x.split(':');
  S.routes.push({ agent, to, item, calls: +calls, via: ['gw-a'] });
}

const rng = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
window.seeded = rng; window.hashOf = hash;

const NAMESPACES = words('payments risk support lending claims onboarding treasury compliance marketing fraud-ops hr legal logistics pricing underwriting collections wealth cards branch data-platform sre procurement research sales');
const FRAMEWORKS = ['kagent', 'LangGraph', 'CrewAI', 'AutoGen'];
const VERB = words('claims invoice payment dispute kyc loan quote policy account card refund ticket lead contract vendor report alert case order limit');
const NOUN = words('triage assistant analyst screener router reconciler reviewer summariser checker planner drafter monitor');
// Destructive or money-moving tools are the ones tool-authz refuses.
const RESTRICTED = { 'ledger-mcp': words('void_invoice post_journal issue_refund close_period approve_journal'), 'crm-mcp': words('delete_contact merge_accounts export_contacts'), 'github-mcp': words('delete_branch delete_file create_release create_repository') };
// Left unused at every fleet size, so the Advisor always has something real to point at.
const NEVER = new Set(words('merge_pull_request open_pull_request update_contact fork_repository export_ledger'));

/* Agents 6..n of a larger fleet, with their routes. */
window.makeFleet = n => {
  const R = rng(1000 + n), agents = [], routes = [];
  const pick = l => l[Math.floor(R() * l.length)], skew = l => l[Math.floor(R() ** 2.2 * l.length)];
  const servers = Object.keys(S.tools), nns = n <= 50 ? 8 : n <= 1000 ? 16 : NAMESPACES.length;
  const allowed = Object.fromEntries(servers.map(s => [s, S.tools[s].filter(t => !NEVER.has(t) && !RESTRICTED[s].includes(t))]));
  for (let i = S.agents.length; i < n; i++) {
    const id = `${pick(VERB)}-${pick(NOUN)}-${String(i + 1).padStart(n > 1000 ? 5 : 4, '0')}`;
    const a = { id, name: id, namespace: skew(NAMESPACES.slice(0, nns)), boundary: 'prod', runtime: skew(FRAMEWORKS) };
    agents.push(a);
    const fast = R() < .6, llm = fast ? 'llm-b' : 'llm-a', ask = fast ? 'fast' : 'chat-default';
    const r = { agent: id, to: llm, item: fast ? 'model-small' : 'model-large', calls: 1 + Math.floor(R() ** 2 * 18), via: ['gw-a'], ask };
    if (R() < .015) r.denied = { at: 'gw-a', policy: 'token-budget' };
    else if (R() < .008) r.via = []; // straight to the provider, round agentgateway
    routes.push(r);
    const s = pick(servers), used = new Set();
    for (let k = 1 + Math.floor(R() * 3); k > 0; k--) used.add(skew(allowed[s]));
    for (const item of used) routes.push({ agent: id, to: s, item, calls: 1 + Math.floor(R() ** 2 * 9), via: ['gw-a'] });
    if (R() < .035) routes.push({ agent: id, to: s, item: pick(RESTRICTED[s]), calls: 1 + Math.floor(R() * 4), via: ['gw-a'], denied: { at: 'gw-a', policy: 'tool-authz' } });
  }
  return { agents, routes };
};

/* ---------- Agent Substrate worker pools ---------- */
// [pool, runtime class, workers, slots per worker]
const POOLS = {
  5: [['sandbox-gvisor', 'gvisor', 2, 3], ['general-default', 'default', 2, 2]],
  50: [['sandbox-gvisor', 'gvisor', 3, 4], ['highmem-gvisor', 'gvisor', 2, 4], ['general-default', 'default', 2, 4]],
  1000: [['sandbox-gvisor', 'gvisor', 4, 24], ['highmem-gvisor', 'gvisor', 2, 24], ['general-default', 'default', 4, 20]],
  10000: [['sandbox-gvisor', 'gvisor', 16, 40], ['highmem-gvisor', 'gvisor', 8, 40], ['general-default', 'default', 20, 40]],
};
const RUNNING = { 5: 4, 50: 14, 1000: 168, 10000: 1460 };
window.makeSubstrate = (agents, n) => {
  const R = rng(7 + n), pools = [], workers = [], actors = {};
  for (const [id, cls, w, slots] of POOLS[n]) {
    const p = { id, runtimeClass: cls, workers: [] };
    pools.push(p);
    for (let i = 1; i <= w; i++) {
      const wk = { id: `${id.split('-')[0]}-worker-${String(i).padStart(2, '0')}`, pool: id, slots: Array(slots).fill(null) };
      p.workers.push(wk); workers.push(wk);
    }
  }
  const place = (agent, wk) => { const i = wk.slots.indexOf(null); wk.slots[i] = agent; return i; };
  const W = Object.fromEntries(workers.map(w => [w.id, w]));
  // The five sample agents have fixed homes. ticket-router is suspended, with a snapshot.
  const fixed = { 'invoice-triage': ['general', 0], 'refund-assistant': ['general', 1], 'credit-analyst': ['sandbox', 0], 'fraud-screener': ['sandbox', 1], 'ticket-router': ['general', 1], 'invoice-triage@cluster-b': ['general', 0] };
  for (const a of agents) {
    const f = fixed[a.id], wk = f ? pools.find(p => p.id.startsWith(f[0])).workers[f[1]] : null;
    actors[a.id] = { worker: wk ? wk.id : workers[Math.floor(R() * workers.length)].id, slot: null, running: false, since: 2 + Math.floor(R() * 170), resumeMs: 90 + Math.floor(R() * 320) };
  }
  const run = (id, wk) => { const x = actors[id]; x.worker = wk.id; x.slot = place(id, wk); x.running = true; };
  for (const id of ['invoice-triage', 'refund-assistant', 'credit-analyst', 'fraud-screener']) run(id, W[actors[id].worker]);
  actors['ticket-router'].since = 4;
  actors['fraud-screener'].since = 38; actors['fraud-screener'].resumeMs = 142;
  let left = RUNNING[n] - 4;
  const rest = agents.slice(5).map(a => a.id);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  for (const id of rest) {
    if (!left) break;
    let wk = W[actors[id].worker];
    if (!wk.slots.includes(null)) wk = workers.find(w => w.slots.includes(null));
    run(id, wk); left--;
  }
  return { pools, workers, actors };
};
})();
