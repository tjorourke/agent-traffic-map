// Draws the whole icon set from one SVG: the app icon, its iOS dark and tinted
// variants, the Android adaptive foreground, background and monochrome layers,
// the splash mark and the favicon.
//
//   node scripts/make-icon.mjs                 # from assets/icon/source.svg
//   node scripts/make-icon.mjs path/to/other.svg
//
// To change the icon, replace assets/icon/source.svg (or change SOURCE below)
// and run this again. The SVG must be 1024 by 1024 and follow two rules, which
// is all the variants are worked out from:
//   1. the background is one or more full-canvas <rect width="1024" height="1024">
//      at the top level (not inside <defs>);
//   2. everything else is the mark.
// It renders with headless Chrome (set CHROME to its path if it is elsewhere)
// and scales with sips, so it runs on a Mac with no extra packages.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = 'assets/icon/source.svg'
const source = resolve(process.argv[2] ?? join(root, SOURCE))
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const svg = readFileSync(source, 'utf8')
const open = svg.match(/<svg[^>]*>/)?.[0]
if (!open || !/viewBox="0 0 1024 1024"/.test(open)) throw new Error(`${source} must be an SVG with viewBox="0 0 1024 1024"`)
const inner = svg.slice(svg.indexOf(open) + open.length, svg.lastIndexOf('</svg>'))
const defs = inner.match(/<defs>[\s\S]*?<\/defs>/)?.[0] ?? ''
const body = inner.replace(defs, '')
const BACKGROUND = /<rect\b(?=[^>]*\bwidth="1024")(?=[^>]*\bheight="1024")[^>]*\/>/g
const background = (body.match(BACKGROUND) ?? []).join('')
const mark = body.replace(BACKGROUND, '')
if (!background) throw new Error(`${source} has no full-canvas background <rect> at the top level`)

const doc = (content) => `${open}${defs}${content}</svg>\n`
const scaled = (content, k) => `<g transform="translate(512 512) scale(${k}) translate(-512 -512)">${content}</g>`
/** Every colour in the mark becomes one colour. Paint servers and "none" are left alone. */
const flat = (content, colour) => content.replace(/\b(fill|stroke|stop-color)="(?!none|url\()[^"]*"/g, `$1="${colour}"`)
const rounded = (content, r) => `<clipPath id="app-shape"><rect width="1024" height="1024" rx="${r}"/></clipPath><g clip-path="url(#app-shape)">${content}</g>`

const variants = {
  // iOS, and the icon the header shows.
  'icon.png': doc(background + mark),
  // iOS dark: the mark in its own colours on the system's dark tile.
  'icon-dark.png': doc(mark),
  // iOS tinted: greyscale, which the system colours.
  'icon-tinted.png': doc('<rect width="1024" height="1024" fill="#000"/>' + flat(mark, '#fff')),
  // Android crops the layers of an adaptive icon to their middle two thirds, so the mark is drawn smaller.
  'android-icon-foreground.png': doc(scaled(mark, 0.62)),
  'android-icon-background.png': doc(background),
  'android-icon-monochrome.png': doc(scaled(flat(mark, '#fff'), 0.62)),
  // The splash shows the icon as a rounded tile on the app's canvas.
  'splash-icon.png': doc(rounded(background + mark, 230)),
}

const tmp = mkdtempSync(join(tmpdir(), 'make-icon-'))
for (const [name, content] of Object.entries(variants)) {
  const file = join(tmp, name.replace('.png', '.svg'))
  writeFileSync(file, content)
  const out = join(root, 'assets', name)
  execFileSync(CHROME, ['--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--default-background-color=00000000',
    '--window-size=1024,1024', `--screenshot=${out}`, pathToFileURL(file).href], { stdio: 'ignore' })
  console.log(`assets/${name}`)
}
copyFileSync(join(root, 'assets/splash-icon.png'), join(root, 'assets/favicon.png'))
execFileSync('sips', ['-Z', '48', join(root, 'assets/favicon.png')], { stdio: 'ignore' })
console.log('assets/favicon.png')
