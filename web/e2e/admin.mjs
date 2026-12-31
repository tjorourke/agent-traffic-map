// An admin session for the browser checks that make real calls (Run demo, Ask): a
// cookie signed with the server's own session key, as e2e/gateways.mjs makes one.
// The key comes from E2E_SESSION_KEY or the app's Secret, and is never printed.
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'

export async function signInAdmin(context, base, seconds = 3600) {
  const ns = process.env.E2E_NAMESPACE || 'agent-flow-ui'
  const raw = process.env.E2E_SESSION_KEY || Buffer.from(execFileSync('kubectl', ['-n', ns, 'get', 'secret', 'agent-flow-ui-auth', '-o', 'jsonpath={.data.AUTH_SESSION_KEY}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), 'base64').toString()
  const key = createHash('sha256').update(raw.trim()).digest(), csrf = randomBytes(16).toString('hex'), u = new URL(base)
  const payload = Buffer.from(JSON.stringify({ sub: 'e2e-test', name: 'E2E Admin (test session)', admin: true, csrf, exp: Math.floor(Date.now() / 1000) + seconds })).toString('base64url')
  await context.addCookies([{ name: 'afui_session', value: payload + '.' + createHmac('sha256', key).update('session.' + payload).digest('base64url'), domain: u.hostname, path: '/', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' }])
  return csrf
}
