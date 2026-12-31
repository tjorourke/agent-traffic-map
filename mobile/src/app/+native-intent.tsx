import { connectRoute, parseConnectLink } from '../shared/link'

// The QR code the web app shows holds agenttraffic://connect?url=…&token=…. A
// link like that names its screen where a web address has its host, so it is
// turned into the app's own route here, whether it opened the app or arrived
// while it was running. Every other link is left as it came. Nothing is logged:
// the link carries the token.
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const link = parseConnectLink(path)
    return link ? connectRoute(link) : path
  } catch {
    return '/'
  }
}
