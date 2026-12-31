// One screenshot of each main view against a running app, at each width in light and dark. Reads only: nothing is
// applied, run or asked. Usage: node e2e/shots.mjs <base url> <screenshot dir> [--widths=1280,1440,1920] [--themes=light,dark]
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { mkdirSync } from 'node:fs'

const pos = process.argv.slice(2).filter(a => !a.startsWith('--'))
const flag = n => process.argv.find(a => a.startsWith('--' + n + '='))?.split('=')[1]
const base = pos[0].replace(/\/?$/, '/'), dir = pos[1]
const widths = (flag('widths') || '1280,1440,1920').split(',').map(Number), themes = (flag('themes') || 'light,dark').split(',')
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch()
const missing = [], taken = []

for (const width of widths) for (const theme of themes) {
  const page = await browser.newPage({ viewport: { width, height: Math.round(width * 9 / 16) }, reducedMotion: 'reduce' })
  const tag = `${width}-${theme}`
  const home = async (q = '') => { await page.goto(`${base}?theme=${theme}${q}`); await page.waitForFunction(() => window.ready, null, { timeout: 60000 }); await waitSettled(page, 1200) }
  const shot = async (name, locator) => {
    await page.evaluate(() => document.fonts.ready)
    await (locator || page).screenshot({ path: `${dir}/${name}-${tag}.png`, animations: 'disabled' })
    taken.push(`${name}-${tag}`)
  }
  const view = async (name, f) => { try { await f() } catch (e) { missing.push(`${name}-${tag}: ${e.message.split('\n')[0].slice(0, 140)}`) } }
  const tool = async name => {
    await page.evaluate(n => window.FACTORY.open(n), name)
    await page.waitForFunction(n => { const b = document.querySelector('#fxbody'); return b && b.dataset.tool === n && !/^Reading/.test(b.innerText) && !b.querySelector('[role=status]:not([data-egpending])') }, name, { timeout: 45000 })
    await waitSettled(page, 500)
  }
  const hour = async () => { await home(); await page.click('[data-range="1h"]'); await page.waitForFunction(() => M.range === '1h' && liveData && liveData.range === '1h', null, { timeout: 30000 }); await waitSettled(page, 1500) }

  await view('overview', async () => { await hour(); await shot('overview') })
  await view('topology', async () => { await shot('topology', page.locator('.topo').first()) })
  await view('agent-identity', async () => {
    // An agent the gateway identified in this hour, the busiest first.
    const agent = await page.evaluate(() => Object.keys(A).filter(a => A[a].identity?.source === 'agentid').sort((a, b) => (A[b].identity.resolved || 0) - (A[a].identity.resolved || 0))[0])
    if (!agent) throw new Error('no agent was identified by the gateway in the last hour')
    await page.evaluate(a => { closeAll(); openModal('agentid:' + a, null) }, agent); await waitSettled(page, 900)
    await shot('agent-identity')
    await page.evaluate(() => closeAll())
  })
  await view('environment', async () => { await page.locator('[data-environment]').click(); await page.locator('#fxbody[data-tool=fleet] h2').waitFor({ timeout: 30000 }); await waitSettled(page, 600); await shot('environment') })
  await view('explore', async () => { await tool('waterfall'); await shot('explore') })
  await view('egress', async () => { await tool('egress'); await shot('egress'); await page.locator('#fx [data-fx=close]').click() })
  await view('fix-it', async () => {
    await home('#/advisor')
    if (!(await page.locator('[data-fixit="start"]').count())) { await page.click('nav [data-view="advisor"]'); await waitSettled(page, 700) }
    await page.locator('[data-fixit="start"]').first().click(); await waitSettled(page, 700)
    const ns = page.locator('#fixit [data-fixns]').first()
    if (await ns.count()) {
      await ns.click(); await waitSettled(page, 400)
      if (await page.locator('#fixit [data-fixnext]:not([disabled])').count() && !(await page.locator('#fixit [data-fixagent]').count())) await page.locator('#fixit [data-fixnext]').first().click()
      await waitSettled(page, 400)
      const agent = page.locator('#fixit [data-fixagent]:not([disabled])').first()
      if (await agent.count()) {
        if (!(await agent.isChecked())) await agent.check()
        await page.locator('#fixit [data-fixnext]:not([disabled])').first().click(); await waitSettled(page, 3000)
      }
    }
    await shot('fix-it')
  })
  await view('help', async () => { await home(); await page.locator('[data-help]').first().click(); await waitSettled(page, 700); await shot('help') })
  await view('finance-story', async () => {
    await home(); await page.locator('#page [data-mode=party]').click(); await page.waitForFunction(() => !isLive(), null, { timeout: 15000 })
    await page.locator('[data-story]').first().click(); await page.locator('#finance .story-current h2').waitFor({ timeout: 15000 }); await waitSettled(page, 800)
    await shot('finance-story')
  })
  await page.close()
}
await browser.close()
console.log(`${taken.length} screenshots in ${dir}`)
for (const m of missing) console.log('MISSING ' + m)
process.exit(missing.length ? 1 : 0)
