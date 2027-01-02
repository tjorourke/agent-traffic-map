// Keycloak sign-in for approvals. The phone signs in with the public client
// agent-flow-mobile using the authorisation code flow with PKCE, in the system's
// own sign-in sheet (ASWebAuthenticationSession on iOS). The tokens stay in the
// Keychain and are sent only to the connected server, as the approver's own token.
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'

export const REDIRECT_URI = 'agenttraffic://auth/callback'
const KEY = 'approvals-keycloak'

export interface SignIn {
  issuer: string
  clientId: string
  access: string
  refresh: string
  /** Access token expiry, ms since the epoch. */
  exp: number
  name: string
}

export async function loadSignIn(): Promise<SignIn | null> {
  try {
    const v = await SecureStore.getItemAsync(KEY)
    return v ? (JSON.parse(v) as SignIn) : null
  } catch {
    return null
  }
}

const saveSignIn = (s: SignIn) => SecureStore.setItemAsync(KEY, JSON.stringify(s))

export async function clearSignIn(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY).catch(() => {})
}

const b64url = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function randomString(bytes = 32): string {
  const a = Crypto.getRandomBytes(bytes)
  let s = ''
  for (const b of a) s += String.fromCharCode(b)
  return b64url(btoa(s))
}

function claims(jwt: string): Record<string, unknown> {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const raw = atob(part + '==='.slice((part.length + 3) % 4))
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
  } catch {
    return {}
  }
}

interface TokenReply { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string }

async function tokenRequest(issuer: string, form: Record<string, string>): Promise<TokenReply> {
  const res = await fetch(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: Object.entries(form).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&'),
  })
  if (!res.ok) throw new Error(`Keycloak answered ${res.status} for the token.`)
  return (await res.json()) as TokenReply
}

function toSignIn(issuer: string, clientId: string, t: TokenReply, previous?: SignIn): SignIn {
  if (!t.access_token) throw new Error('Keycloak returned no access token.')
  const c = claims(t.id_token ?? t.access_token)
  const name = [c.name, c.preferred_username].find((v) => typeof v === 'string' && v) as string | undefined
  return {
    issuer, clientId,
    access: t.access_token,
    refresh: t.refresh_token ?? previous?.refresh ?? '',
    exp: Date.now() + (t.expires_in ?? 60) * 1000,
    name: name ?? previous?.name ?? '',
  }
}

/** Opens the Keycloak sign-in sheet. Null when the person closes it without signing in. */
export async function signIn(issuer: string, clientId: string): Promise<SignIn | null> {
  const verifier = randomString(48)
  const challenge = b64url(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 }))
  const state = randomString(16)
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  const result = await WebBrowser.openAuthSessionAsync(`${issuer}/protocol/openid-connect/auth?${q.toString()}`, REDIRECT_URI)
  if (result.type !== 'success') return null
  const back = new URLSearchParams(result.url.split('?')[1] ?? '')
  if (back.get('state') !== state) throw new Error('The sign-in answer did not match this request.')
  const code = back.get('code')
  if (!code) throw new Error(back.get('error_description') ?? 'Keycloak did not return a sign-in code.')
  const s = toSignIn(issuer, clientId, await tokenRequest(issuer, {
    grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: REDIRECT_URI, code_verifier: verifier,
  }))
  await saveSignIn(s)
  return s
}

/** The access token, refreshed shortly before it expires. Null when signed out or the refresh failed. */
export async function freshToken(s: SignIn | null): Promise<{ token: string | null; signIn: SignIn | null }> {
  if (!s) return { token: null, signIn: null }
  if (s.exp - Date.now() > 30000) return { token: s.access, signIn: s }
  if (!s.refresh) return { token: null, signIn: null }
  try {
    const next = toSignIn(s.issuer, s.clientId, await tokenRequest(s.issuer, {
      grant_type: 'refresh_token', client_id: s.clientId, refresh_token: s.refresh,
    }), s)
    await saveSignIn(next)
    return { token: next.access, signIn: next }
  } catch {
    return { token: null, signIn: null }
  }
}

export async function signOut(s: SignIn | null): Promise<void> {
  if (s?.refresh) {
    await fetch(`${s.issuer}/protocol/openid-connect/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `client_id=${encodeURIComponent(s.clientId)}&refresh_token=${encodeURIComponent(s.refresh)}`,
    }).catch(() => null)
  }
  await clearSignIn()
}
