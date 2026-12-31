// The web app's Solo skin (web/src/skins.css, data-skin='b'), light and dark.
// Purple is an accent only, never a surface.
import type { Health } from './model'

export interface Palette {
  dark: boolean
  canvas: string
  canvas2: string
  card: string
  glass: string
  glassLine: string
  raise: string
  line: string
  lineStrong: string
  ink: string
  ink2: string
  muted: string
  accent: string
  allow: string
  block: string
  warn: string
  bandGreen: string
  bandAmber: string
  bandRed: string
  washOk: string
  washAmber: string
  washBlock: string
  mcp: string
}

export const light: Palette = {
  dark: false,
  canvas: '#f7f8fa', canvas2: '#eceef3', card: '#ffffff',
  glass: 'rgba(255, 255, 255, 0.82)', glassLine: 'rgba(20, 24, 35, 0.08)',
  raise: '#f0f2f5', line: '#dde1e7', lineStrong: '#aab2be',
  ink: '#14151c', ink2: '#2f3440', muted: '#525a68',
  accent: '#7b33ea',
  allow: '#0f7434', block: '#c81e1e', warn: '#9a4000',
  bandGreen: '#22a35a', bandAmber: '#e59a1c', bandRed: '#dc4444',
  washOk: '#e3f5e8', washAmber: '#fdf0d5', washBlock: '#fdeaea',
  mcp: '#006891',
}

export const dark: Palette = {
  dark: true,
  canvas: '#141517', canvas2: '#1c1e21', card: '#222428',
  glass: 'rgba(40, 43, 48, 0.72)', glassLine: 'rgba(255, 255, 255, 0.13)',
  raise: '#2e3136', line: '#3b3f46', lineStrong: '#666d78',
  ink: '#f4f5f6', ink2: '#d9dce0', muted: '#aeb3bc',
  accent: '#c4a1fd',
  allow: '#6ccf70', block: '#ff8a82', warn: '#ffb357',
  bandGreen: '#56b85b', bandAmber: '#f2a33a', bandRed: '#ee5f5b',
  washOk: '#25362a', washAmber: '#40331f', washBlock: '#412b2d',
  mcp: '#20b7f3',
}

export const palette = (isDark: boolean): Palette => (isDark ? dark : light)

/** Text colour, solid fill and pale wash for a state. */
export function tone(p: Palette, h: Health) {
  if (h === 'healthy') return { ink: p.allow, band: p.bandGreen, wash: p.washOk }
  if (h === 'warning') return { ink: p.warn, band: p.bandAmber, wash: p.washAmber }
  return { ink: p.block, band: p.bandRed, wash: p.washBlock }
}
