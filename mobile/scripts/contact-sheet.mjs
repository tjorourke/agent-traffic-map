// Builds one contact-sheet PNG per platform from the mockup screenshots, by
// laying them out in an HTML page and capturing it with headless Chrome.
//   node scripts/contact-sheet.mjs <shots dir>        (expects ios/ and android/ inside)
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? '.')
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const three = (f) => ['healthy', 'warning', 'incident'].map(f)

const sheets = {
  ios: {
    title: 'kagent Traffic · iPhone mockups',
    note: 'App screens: iOS 26.2 simulator (iPhone 17 Pro, and iPad mini at 744pt for the unfolded size). Widgets and the banner: the real SwiftUI views rendered off-device with ImageRenderer.',
    rows: [
      ['Home Screen widgets, small and medium · light', 300, three((s) => `widgets-home-${s}-light`)],
      ['Home Screen widgets · dark', 300, three((s) => `widgets-home-${s}-dark`)],
      ['Lock Screen widgets, rectangular and circular', 230, three((s) => `widgets-lock-${s}`)],
      ['Status · light', 620, three((s) => `app-phone-status-${s}-light`)],
      ['Status · dark', 620, three((s) => `app-phone-status-${s}-dark`)],
      ['Alerts, alert detail, settings', 620, ['app-phone-alerts-incident-light', 'app-phone-alert-detail-incident-light', 'app-phone-alerts-healthy-dark', 'app-phone-alert-detail-warning-dark', 'app-phone-settings-light']],
      ['About 720pt wide (unfolded)', 620, ['app-wide744-status-incident-light', 'app-wide744-alerts-incident-dark', 'app-wide744-settings-light']],
      ['Example alert (drawn, not captured)', 170, ['notification-banner-light-STATIC', 'notification-banner-dark-STATIC']],
    ],
  },
  android: {
    title: 'kagent Traffic · Android mockups',
    note: 'Everything here is captured from the Android 16 emulator (Pixel 9), release build. The widgets are the real ones, pinned to the Home Screen.',
    rows: [
      ['Home Screen widgets, small and medium · light', 620, three((s) => `widgets-home-${s}-light`)],
      ['Home Screen widgets · dark', 620, three((s) => `widgets-home-${s}-dark`)],
      ['Status · light', 620, three((s) => `app-phone-status-${s}-light`)],
      ['Status · dark', 620, three((s) => `app-phone-status-${s}-dark`)],
      ['Alerts, alert detail, settings', 620, ['app-phone-alerts-incident-light', 'app-phone-alert-detail-incident-light', 'app-phone-alerts-healthy-dark', 'app-phone-alert-detail-warning-dark', 'app-phone-settings-light']],
      ['About 720dp wide (unfolded)', 620, ['app-wide720-status-incident-light', 'app-wide720-alerts-incident-dark', 'app-wide720-settings-light']],
      ['Example alert', 620, ['notification-headsup-light', 'notification-shade-light']],
    ],
  },
}

for (const [platform, sheet] of Object.entries(sheets)) {
  const dir = join(root, platform)
  let height = 150
  const rows = sheet.rows.map(([label, h, files]) => {
    const imgs = files.filter((f) => existsSync(join(dir, `${f}.png`)) || console.warn(`missing ${platform}/${f}.png`))
    height += h + 74
    return `<h2>${label}</h2><div class="row">${imgs.map((f) => `<figure><img style="height:${h}px" src="file://${join(dir, `${f}.png`)}"><figcaption>${f}</figcaption></figure>`).join('')}</div>`
  })
  const html = `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 36px 44px; background: #eef0f4; color: #14151c; font: 15px -apple-system, 'Inter', sans-serif; width: 1900px; }
    h1 { font-size: 30px; margin: 0 0 4px; letter-spacing: -0.5px; } p { margin: 0 0 8px; color: #525a68; }
    h2 { font-size: 14px; letter-spacing: .06em; text-transform: uppercase; color: #525a68; margin: 24px 0 8px; }
    .row { display: flex; gap: 18px; align-items: flex-start; } figure { margin: 0; }
    img { display: block; border-radius: 14px; box-shadow: 0 2px 10px rgb(20 24 35 / .18); }
    figcaption { font: 11px ui-monospace, monospace; color: #6b7382; margin-top: 5px; }
  </style><h1>${sheet.title}</h1><p>${sheet.note}</p>${rows.join('')}`
  const page = join(dir, 'contact-sheet.html')
  writeFileSync(page, html)
  execFileSync(CHROME, ['--headless', '--hide-scrollbars', `--screenshot=${join(dir, 'contact-sheet.png')}`, `--window-size=1990,${height}`, `file://${page}`], { stdio: 'ignore' })
  console.log(`${platform}/contact-sheet.png`)
}
