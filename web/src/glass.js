// The glass design shares the home page's backdrop and its accessibility mode,
// both of which that page keeps in the browser.
import { useEffect, useState } from 'react'

const PICTURES = {
  light: { mountains: 'day2', morning: 'day', gradient: 'grad-light', neutral: '' },
  dark: { mountains: 'dusk', night: 'night', gradient: 'grad-dark', neutral: '' },
}
const stored = (key) => { try { return localStorage.getItem(key) } catch { return null } }

// The picture behind everything, as a CSS value: the one chosen on the home page.
export function backdropFor(theme) {
  let chosen = {}
  try { chosen = JSON.parse(stored('afv5.settings')) || {} } catch { /* the default picture */ }
  const set = PICTURES[theme === 'dark' ? 'dark' : 'light']
  const file = set[chosen[theme === 'dark' ? 'bgDark' : 'bgLight']] ?? Object.values(set)[0]
  if (!file) return 'none'
  const page = window.frameElement ? window.parent : window
  const small = page.innerWidth * page.devicePixelRatio < 1400
  // From the root: a url() in a custom property is resolved against the stylesheet that uses it.
  return `url(/v5/${file}${small ? '-sm' : ''}.webp)`
}

// Accessibility mode is switched on the main page (x, or Factory tools) and
// followed here: solid surfaces, strong outlines, no picture and no blur.
export function followAccessibility() {
  const on = new URLSearchParams(window.location.search).get('a11y') === '1' || stored('afx.a11y') === '1'
  document.documentElement.classList.toggle('a11y', on)
}

// Where the backdrop goes. Inside the home page it is laid over that page's own
// picture, to the pixel, so the header and the stage share one backdrop; the frame
// is scaled with the page, hence the factor.
export function useShellBackdrop(theme) {
  const [, again] = useState(0)
  useEffect(() => {
    const redo = () => again((n) => n + 1)
    const page = window.frameElement ? window.parent : null
    window.addEventListener('resize', redo)
    window.addEventListener('storage', redo)
    page?.addEventListener('resize', redo)
    return () => { window.removeEventListener('resize', redo); window.removeEventListener('storage', redo); page?.removeEventListener('resize', redo) }
  }, [])
  const style = { '--backdrop': backdropFor(theme) }
  const frame = window.frameElement
  if (frame) {
    const r = frame.getBoundingClientRect()
    const k = r.width / window.innerWidth || 1
    Object.assign(style, { left: -r.left / k, top: -r.top / k, width: window.parent.innerWidth / k, height: window.parent.innerHeight / k })
  }
  return style
}
