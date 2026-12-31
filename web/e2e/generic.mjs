// node e2e/generic.mjs <deployment origin> <screenshot directory> [expected bypass agent]
import { chromium } from 'playwright'
import { resizeTo } from './settled.mjs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const [base, dir, expected] = process.argv.slice(2)
assert(base && dir)
await mkdir(dir, { recursive: true })
const browser = await chromium.launch()
const failures = []
const check = (ok, name) => { if (!ok) failures.push(name) }
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.on('pageerror', () => failures.push('Uncaught page error'))
  const size = width => page.setViewportSize({ width, height: Math.round(width * 9 / 16) })
  const shot = async name => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
  }
  const clear = async selectors => page.evaluate(selectors => {
    const boxes = Array.from(document.querySelectorAll(selectors)).filter(e => e.offsetWidth).map(e => e.getBoundingClientRect())
    return boxes.length > 1 && boxes.every((a, i) => a.left >= 0 && a.top >= 0 && a.bottom <= innerHeight + 1 && a.right <= innerWidth + 1 &&
      boxes.slice(i + 1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top))
  }, selectors)
  await size(1440)
  await page.goto(new URL('/?heat=1', base).href)
  await page.waitForFunction(() => window.ready && isLive())
  await page.locator('[data-range="1h"]').click()
  await page.waitForFunction(() => M.range === '1h')
  await page.waitForFunction(() => document.querySelector('#fxheat')?.textContent)
  for (const width of [1280, 1440, 1920]) {
    await resizeTo(page, width, Math.round(width * 9 / 16))
    check(await clear('.brand, nav[aria-label=Pages], .utilities, .page-actions, #page h1, #page .kpi'), 'Layout at ' + width)
    check(await clear('#fxbar button,#fxheat'), 'Toolbar at ' + width)
    check(await page.evaluate(() => {
      const chip = document.querySelector('#auth')?.getBoundingClientRect()
      return !AUTH.configured || (chip?.width > 0 && chip.right <= innerWidth && chip.right > innerWidth * .85 && chip.top < innerHeight * .12)
    }), 'Sign-in placement at ' + width)
    check(!await page.locator('#page .pnote:visible').count(), 'Permanent page note')
    await shot('overview-' + width)
  }
  if (expected) check(await page.evaluate(id => {
    const bypass = ROUTES.filter(r => r.bypass)
    return bypass.length > 0 && bypass.every(r => r.agent === id && !r.denied && !r.via.length)
  }, expected), 'Unexpected or absent bypass in last hour')
  await page.evaluate(() => openModal('paths:direct:', null))
  await shot('bypass')
  await page.evaluate(() => closeAll())
  await size(1440)
  await page.locator('[data-environment]').click()
  await page.locator('#fxbody[data-tool=fleet] h2').waitFor()
  check(await page.evaluate(() => liveData.discovery?.length > 0 && liveData.discovery.every(x => document.querySelector('#fxbody').textContent.includes(x.namespace || x.address || x.issuer || x.gateway))), 'Discovery evidence')
  await shot('environment')
  const tabs = page.locator('#fx nav [role=tab]')
  check(await tabs.count() === 16, 'Explore tool count')
  for (const tab of await tabs.all()) {
    const key = (await tab.getAttribute('data-fx')).split(':')[1]
    await tab.click()
    await page.waitForFunction(key => {
      const body = document.querySelector('#fxbody')
      return body.dataset.tool === key && !body.querySelector('[role=status]:not([data-egpending])') && !/Reading…/.test(body.innerText)
    }, key, { timeout: 30000 }).catch(() => failures.push(key + ' timed out'))
    check(await page.evaluate(() => {
      const body = document.querySelector('#fxbody')
      return body.clientHeight > innerHeight * .6 && body.children.length > 1 && !body.querySelector('[role=alert]') &&
        !/undefined|NaN|\[object Object\]/.test(body.innerText)
    }), 'Explore ' + key)
    await shot('explore-' + key)
  }
  await page.locator('#fx [data-fx=close]').click()
  await page.locator('#page [data-mode=party]').click()
  await page.waitForFunction(() => !isLive() && D.gateways.length === 1)
  await page.evaluate(() => { window.homeBeforeStory = document.querySelector('.home') })
  await page.locator('[data-story]').click()
  await page.locator('#finance .story-current h2').waitFor()
  check(await page.evaluate(() => window.homeBeforeStory === document.querySelector('.home') && !document.querySelector('#embed') && location.search === '?story=finance'), 'Finance changed shell or URL')
  for (const width of [1440, 1920]) {
    await resizeTo(page, width, Math.round(width * 9 / 16))
    check(await clear('#finance header,#finance article,.brand,.utilities'), 'Story geometry at ' + width)
    await shot('finance-' + width)
  }
  await page.locator('.home').focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(new URL('/', base).href)
  await page.waitForFunction(() => window.ready && isLive())
} finally { await browser.close() }
assert.deepEqual(failures, [])
