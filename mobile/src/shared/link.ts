// The link that sets the phone up: agenttraffic://connect?url=<server>&token=<token>.
// The web app draws it as a QR code for a signed-in person. It reaches the app
// from the camera, from the app's own scanner or from a tap, so it is read in one
// place and nothing here ever logs it.
import { baseUrl } from './client'

export interface ConnectLink {
  /** The server's address, as a base URL. */
  serverUrl: string
  token: string
  /** The part of the address a person checks before agreeing: the host, with its port if it has one. */
  host: string
}

const SCHEME = 'agenttraffic:'

/** The host of a server address, or nothing when it is not a plain web address. */
export function hostOf(serverUrl: string): string {
  const m = /^https?:\/\/([a-z0-9]([a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(:\d{1,5})?(\/[^\s?#]*)?$/i.exec(baseUrl(serverUrl))
  return m ? (m[1] + (m[3] ?? '')).toLowerCase() : ''
}

function query(q: string): Map<string, string> | null {
  const out = new Map<string, string>()
  for (const part of q.split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    try {
      const key = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, ' '))
      // Twice the same name is not a link the server made.
      if (out.has(key)) return null
      out.set(key, eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' ')))
    } catch {
      return null
    }
  }
  return out
}

/** Reads an address and a token as a connection, or null when either is not usable. */
export function connection(url: string, token: string): ConnectLink | null {
  const serverUrl = baseUrl(url)
  const host = hostOf(serverUrl)
  // A token is one word. Anything with a space or a control character in it is not one.
  if (!host || !token || token.length > 512 || /[\s\u0000-\u001f\u007f]/.test(token)) return null
  return { serverUrl, token, host }
}

/**
 * Reads a connect link. Both agenttraffic://connect?… (what the QR code holds)
 * and agenttraffic:///connect?… are taken. Anything else, a link with no token,
 * or an address that is not http or https, gives null.
 */
export function parseConnectLink(raw: string): ConnectLink | null {
  const s = (raw ?? '').trim()
  if (s.length > 4096 || s.slice(0, SCHEME.length).toLowerCase() !== SCHEME) return null
  const rest = s.slice(SCHEME.length).replace(/#.*$/, '')
  const at = rest.indexOf('?')
  if (at < 0 || !/^\/{2,3}connect\/?$/i.test(rest.slice(0, at))) return null
  const q = query(rest.slice(at + 1))
  return q ? connection(q.get('url') ?? '', q.get('token') ?? '') : null
}

/** The app's own route for a connection, which the Connect screen reads. */
export function connectRoute(c: ConnectLink): string {
  return `/connect?url=${encodeURIComponent(c.serverUrl)}&token=${encodeURIComponent(c.token)}`
}
