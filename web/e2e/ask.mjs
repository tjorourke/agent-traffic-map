// Ask a question: plain answers, charts and tables, with no database text shown.
// Built page, mocked API, no cluster: npm run build && node e2e/ask.mjs
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { preview } from 'vite'

const W = fileURLToPath(new URL('..', import.meta.url))
const srv = await preview({ root: W, preview: { port: 0, host: '127.0.0.1' } }), base = srv.resolvedUrls.local[0]
const b = await chromium.launch()
let bad = 0
const ok = (n, c, x = '') => { if (!c) bad++; console.log(c ? 'PASS' : 'FAIL', n, c ? '' : x) }
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const now = new Date().toISOString()
const v5 = { generatedAt: now, discovery: [], cluster: 'c', range: '7d', agents: [{ id: 'a1', name: 'a1', namespace: 'n1', runtime: 'r', running: false, state: 'Ready', since: -1, series: Array(24).fill(0), offers: {}, env: [], gatewayKey: [], gatewayOf: [], credentialResolutions: 0 }], pools: [], servers: [], llms: [], gateways: [], routes: [], events: [], eventTotal: 0, series: { requests: Array(24).fill(0), mcp: Array(24).fill(0), denied: Array(24).fill(0) }, p95Ms: 0, p95Calls: 0, p95By: {}, tokens: { total: 0, input: 0, output: 0, calls: 0 }, models: [], advisories: [], identityChecks: [], traces: [], unavailable: [], sources: {} }

for (const [width, height] of [[1024, 720], [1440, 900], [390, 844]]) {
  for (const theme of ['light', 'dark']) {
    const name = width + ' ' + theme
    const ctx = await b.newContext({ viewport: { width, height }, colorScheme: theme })
    const p = await ctx.newPage(), errs = [], posts = []
    p.on('pageerror', e => errs.push(e.message))
    let mode = 'chart', release = null
    await ctx.route('**/api/**', async r => {
      const u = new URL(r.request().url()).pathname
      if (u === '/api/v5') return r.fulfill({ json: v5 })
      if (u === '/api/auth/me') return r.fulfill({ json: { name: 'A', configured: true, signedIn: true, admin: true, csrf: 'tok' } })
      if (u === '/api/factory/demo') return r.fulfill({ json: { running: false, configured: true, steps: [], mode: '' } })
      if (u === '/api/factory/ask') {
        posts.push(r.request().postDataJSON().question)
        if (mode === 'chart') {
          await new Promise(resolve => { release = resolve })
          return r.fulfill({ json: { answer: 'support-agent made 42 LLM calls today.', columns: ['agent', 'llm_calls'], rows: [{ agent: 'support-agent', llm_calls: '42' }, { agent: 'refund-assistant', llm_calls: '18' }], sql: 'SELECT count() FROM genai_spans' } })
        }
        if (mode === 'table') return r.fulfill({ json: { answer: 'Yes, delete_pipeline was denied 3 times in the last 24 hours.', columns: ['tool', 'service', 'reason', 'denied_calls'], rows: [{ tool: 'delete_pipeline', service: 'ci-pipeline', reason: 'Authorisation', denied_calls: 3 }] } })
        if (mode === 'empty') return r.fulfill({ json: { answer: 'Nothing matched in this time window.', rows: [] } })
        if (mode === 'http') return r.fulfill({ status: 500, json: { error: 'goroutine 1: SELECT count() FROM genai_spans' } })
        return r.fulfill({ json: { error: "I couldn't answer that from the recorded data", rows: [] } })
      }
      return r.fulfill({ status: 503, json: { error: 'none' } })
    })
    const panel = async () => p.locator('#fxbody').innerText()
    const noSQL = async label => {
      const html = await p.locator('#fxbody').innerHTML()
      ok(name + ': ' + label + ' shows no SQL', !/\bSELECT\b|\bFROM\b|\bSQL\b|\bClickHouse\b|goroutine/.test(await panel()) && !/id="asksql"/.test(html), await panel())
    }
    const fits = async label => {
      const f = await p.evaluate(() => {
        const body = document.querySelector('#fxbody'), panel = document.querySelector('#askpanel')
        return { body: body.scrollWidth - body.clientWidth, panel: panel.scrollWidth - panel.clientWidth }
      })
      ok(name + ': ' + label + ' fits', f.body <= 1 && f.panel <= 1, JSON.stringify(f))
    }
    const ask = async q => {
      await p.fill('#fxbody [data-fxset="q"]', q)
      await p.click('#fxask button')
    }
    try {
      await p.goto(base + '?fx=ask&theme=' + theme + '&view=flow')
      await p.waitForFunction(() => window.ready && window.FACTORY)
      await waitSettled(p, 500)
      await p.evaluate(() => FACTORY.open('ask'))
      await p.locator('#askpanel').waitFor()
      ok(name + ': theme', (await p.evaluate(() => document.documentElement.classList.contains('dark'))) === (theme === 'dark'))
      ok(name + ': suggestions', await p.locator('#askpanel [data-fx^="example:"]').count() >= 3)
      await noSQL('initial panel')
      await fits('initial panel')

      await p.click('#askpanel [data-fx="example:0"]')
      await p.locator('.fx-ask-working').waitFor()
      ok(name + ': working state', (await p.locator('.fx-ask-working').innerText()).includes('Working it out…'))
      while (!release) await p.waitForTimeout(20)
      release()
      await p.locator('#askanswer').waitFor()
      ok(name + ': answer first', await p.evaluate(() => {
        const r = document.querySelector('#askresult')
        return r.firstElementChild.id === 'askanswer' && r.firstElementChild.textContent === 'support-agent made 42 LLM calls today.'
      }))
      ok(name + ': chart caption', (await p.locator('.fx-ask-chart figcaption').innerText()) === 'LLM calls by agent')
      ok(name + ': chart', await p.locator('#askresult .fx-ask-chart li').count() === 2 && await p.locator('#askresult table').count() === 0)
      await noSQL('chart')
      await fits('chart')
      if (shots) {
        await p.locator('#askresult').scrollIntoViewIfNeeded()
        await p.screenshot({ path: shots + '/local-' + width + '-' + theme + '-chart.png' })
      }

      mode = 'table'
      await ask('Were any tool calls denied in the last 24 hours?')
      await p.locator('#askresult table').waitFor()
      ok(name + ': table', /delete_pipeline/.test(await p.locator('#askresult table').innerText()))
      await noSQL('table')
      await fits('table')
      const tableFit = await p.evaluate(() => [...document.querySelectorAll('#askresult .fx-ask-table')].every(e => {
        const r = document.querySelector('#askresult').getBoundingClientRect(), b = e.getBoundingClientRect()
        return b.right <= r.right + 1 && e.scrollWidth <= e.clientWidth + 1
      }))
      ok(name + ': every table column is visible', tableFit)
      if (shots) await p.screenshot({ path: shots + '/local-' + width + '-' + theme + '-table.png' })

      mode = 'empty'
      await ask('Anything else?')
      await p.waitForFunction(() => document.querySelector('#askanswer')?.textContent === 'Nothing matched in this time window.')
      ok(name + ': empty', await p.locator('#askresult table, #askresult .fx-ask-chart').count() === 0)

      for (const m of ['error', 'http']) {
        mode = m
        await ask('Another question')
        await p.locator('.fx-ask-error').waitFor()
        ok(name + ': friendly ' + m, (await p.locator('.fx-ask-error').innerText()) === "I couldn't answer that from the recorded data")
        await noSQL(m)
        await p.evaluate(() => document.querySelector('.fx-ask-error')?.remove())
      }

      const before = posts.length
      await p.goto(base + '?mode=party&fx=ask&theme=' + theme + '&view=flow')
      await p.waitForFunction(() => window.ready && window.FACTORY)
      await waitSettled(p, 500)
      await p.evaluate(() => FACTORY.open('ask'))
      await p.locator('#askpanel').waitFor()
      for (let i = 0; i < 4; i++) {
        const details = p.locator('#askpanel > details')
        if (await details.count()) await details.evaluate(e => { e.open = true })
        await p.click('#askpanel [data-fx="example:' + i + '"]')
        await p.locator('#askanswer').waitFor()
        ok(name + ': simulated suggestion ' + (i + 1), (await p.locator('#askanswer').innerText()).length > 10)
      }
      ok(name + ': simulated makes no request', posts.length === before, JSON.stringify(posts))
      await noSQL('simulated')
      await fits('simulated')
      ok(name + ': no page errors', !errs.length, errs.join('; '))
    } catch (e) {
      ok(name + ': completed', false, e.message + '\n' + await p.locator('body').innerText().catch(() => ''))
      if (release) release()
    }
    await ctx.close()
  }
}
await b.close()
await srv.close?.()
process.exit(bad ? 1 : 0)
