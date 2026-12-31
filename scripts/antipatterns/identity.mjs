// Agent identity on the live map: the bypass list, an agent's identity card, a model call's
// identity and the identity checks. Reads only; needs a cluster with the agw-antipatterns sample.
// Usage: node e2e/identity.mjs [base url] [screenshot dir]
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright')
const base = (process.argv[2] || process.env.APP_URL).replace(/\/?$/, '/')
const shots = process.argv[3] || ''
const fails = [], passes = []
// The agent whose identity card is read in full. A sample agent on the mock model by default, so the suite needs no
// call to a real model; Good vs Bad gives it traffic. IDENTITY_AGENT=<namespace>/<name> reads another.
const [NS, AGENT] = (process.env.IDENTITY_AGENT || 'agw-antipatterns/guard-good').split('/')
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: +(process.env.WIDTH || 1600), height: +(process.env.HEIGHT || 900) } })
await page.context().addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
const errors = []
page.on('pageerror', e => errors.push(e.message))
const settle = (ms = 900) => page.waitForTimeout(ms)
const shot = async name => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
const openKey = async key => { await page.evaluate(k => { closeAll(); closeSettings(true); openModal(k, null) }, key); await settle() }
const top = () => page.evaluate(() => stack.length ? stack[stack.length - 1].el.querySelector('.modal').innerText : '')
const range = async r => {
  await page.evaluate(() => { closeAll(); if (CTX) setContext(null, true) })
  await page.click(`[data-range="${r}"]`)
  await page.waitForFunction(r => liveData && liveData.range === r && M.range === r && !CTX, r, { timeout: 30000 })
  await settle(1200)
}

await page.goto(base)
await page.waitForFunction(() => window.ready, null, { timeout: 30000 })
await settle()

// (a) The last hour: the only calls round the gateway are the sample that does it on purpose.
await range('1h')
const by = await page.evaluate(() => ROUTES.filter(r => r.bypass).map(r => ({ agent: r.agent, ns: A[r.agent]?.namespace, to: r.item, kind: r.kind, calls: r.calls })))
ok('bypass: only agw-antipatterns/bypass-bad goes round the gateway', by.length > 0 && by.every(r => r.agent === 'bypass-bad' && r.ns === 'agw-antipatterns'), by)
ok('bypass: no gateway listener is listed as a direct destination', !by.some(r => /host\.orb\.internal/.test(r.to)), by)
const through = await page.evaluate(() => ROUTES.filter(r => r.kind === 'llm' && !r.bypass && r.via.length).map(r => r.agent))
ok('model calls through the gateway are drawn through it', through.includes(AGENT) && through.includes('limit-good'), through)
const pill = await page.locator('#topo').evaluate(e => e.textContent)
ok('the Topology labels the bypass with its agent', /bypass · bypass-bad/.test(pill), pill.match(/bypass[^\n]*/)?.[0] || '')
await shot('a1-topology-bypass-last-hour')
await openKey(await page.evaluate(() => pathsKey('direct')))
const direct = await top()
ok('the bypass card lists bypass-bad and nobody else', /Gateway bypass/.test(direct) && /bypass-bad/.test(direct) && !/host\.orb\.internal|factory-analyst|bot-tom/.test(direct), direct.slice(0, 300))
await shot('a2-bypass-paths-last-hour')

// (b) An agent's identity. The last hour first, then 24 hours, where a credential record carries the SPIFFE ID.
const identity = async (agent, name) => {
  await openKey('agentid:' + agent)
  const t = await top(), id = await page.evaluate(a => A[a].identity, agent)
  ok(`${name}: identity, UID and session are on the card`, t.includes(id.subject) && t.includes(id.uid) && (!id.session || t.includes(id.session)) && !/undefined|NaN|\[object/.test(t), t.slice(0, 300))
  return { t, id }
}
let { t, id } = await identity(AGENT, AGENT + ', 1h')
ok(`${AGENT} is ${NS}/${AGENT}, resolved by the agentid plugin`, id.subject === `${NS}/${AGENT}` && id.source === 'agentid' && id.uid === id.gatewayUid && /kagent ResolveAgentIdentity via the agentid gateway plugin/.test(t), id)
ok('its per-agent limits and budgets are listed', /60 requests a minute/.test(t) && /per-agent-daily/.test(t) && /per-atespace-daily/.test(t) && /this agent alone/.test(t), t.slice(300, 900))
ok('the namespace rule is stated', /only admits a call when the namespace kagent resolves/.test(t) && t.includes(`namespace is ${NS}`))
await shot('b1-identity-agent-last-hour')
await openKey('agent:' + AGENT)
ok('the agent card has an Agent identity row', new RegExp(`Agent identity\\s*${NS}/${AGENT} · resolved by the agentid plugin`).test(await top()), (await top()).match(/Agent identity[^\n]*\n?[^\n]*/)?.[0])
await shot('b2-agent-card')
const call = await page.evaluate(a => EVENTS.findIndex(e => e[1] === a && e[13]?.agent), AGENT)
if (call >= 0) {
  await openKey('event:' + call)
  const e = await top()
  ok('a model call says who the gateway took it for', /who the gateway took this call for/i.test(e) && e.includes(`${NS}/${AGENT}`) && /kagent ResolveAgentIdentity via the agentid gateway plugin/.test(e), e.slice(0, 400))
  await shot('b3-model-call-identity')
} else ok(`a model call of ${AGENT} is in the feed`, false)
await range('1h')
;({ t, id } = await identity('bypass-bad', 'bypass-bad, 1h'))
ok('bypass-bad has no identity source and no gateway limit', id.source === 'direct' && /None: its model calls do not go through agentgateway/.test(t) && id.limits.length === 0, id)
await shot('b4-identity-bypass-bad')
await range('24h')
;({ t, id } = await identity('limit-good', 'limit-good, 24h'))
ok('limit-good is agw-antipatterns/limit-good', id.subject === 'agw-antipatterns/limit-good' && id.source === 'agentid', id)
// An agent with a model call in the window has a token subject, so its SPIFFE ID is shown even though
// k8s-credential-provider never logged it: the trust domain comes from the records of the actors it did log.
ok('an active agent shows a real SPIFFE ID', !id.actor || (/^spiffe:\/\/[^/]+\/actor\/agw-antipatterns\/session-/.test(id.spiffeId || '') && id.spiffeId.endsWith('/' + id.actor) && t.includes(id.spiffeId) && !/no record in this window carries it/.test(t)), id.spiffeId || `none, actor ${id.actor}`)
await shot('b5-identity-limit-good-24h')
;({ t, id } = await identity('limit-bad', 'limit-bad, 24h'))
ok('limit-bad has a limit and a budget written for it alone', /5 requests a minute/.test(t) && /sample-limit-bad|limit-bad/.test(t) && /under a rule written for it/.test(t), t.slice(300, 900))
await shot('b6-identity-limit-bad-24h')

// (c) The identity checks.
await range('1h')
await page.evaluate(() => go('advisor')); await settle()
const adv = await page.locator('[data-idchecks]').innerText().catch(() => '')
ok('the Advisor has an Identity checks button', /Identity checks: \d of 4 pass/.test(adv), adv)
await shot('c1-advisor-identity-checks-button')
await openKey('idchecks')
const c = await top(), checks = await page.evaluate(() => M.checks)
ok('four checks are listed with their state', checks.length === 4 && checks.every(x => c.includes(x.title) && c.includes(x.detail)), c.slice(0, 300))
ok('sharing a ModelConfig is not a finding', /Agents may share one ModelConfig/.test(c) && !(await page.evaluate(() => Object.values(FIXES).flat().concat(WIDE).some(f => /per-agent audience|agent:</.test(f.join(' '))))))
ok('no advisory names the abandoned agent: audience', !(await page.evaluate(() => JSON.stringify(liveData.advisories))).includes('"agent:'))
await shot('c2-identity-checks')
ok('no page error', errors.length === 0, errors.join(' | '))

await browser.close()
for (const p of passes) console.log('ok   ' + p)
for (const f of fails) console.log('FAIL ' + f)
console.log(`${passes.length} passed, ${fails.length} failed`)
console.log('bypass list: ' + JSON.stringify(by))
process.exit(fails.length ? 1 : 0)
