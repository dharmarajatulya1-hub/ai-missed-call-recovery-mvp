import { leaveNow } from './unsaved';
/**
 * Sign-in: Cognito hosted UI, authorization code + PKCE. Same storage keys as the classic page
 * (sessionStorage at/exp/rt, localStorage svaraa_pkce) so moving between /app and /app/classic
 * keeps the session. HIPAA automatic logoff after 15 minutes without activity.
 */
export type Config = { cognitoDomain: string; clientId: string; redirectUri: string; nonce?: string };

function readConfig(): Config {
  const raw = document.querySelector('meta[name="svaraa-config"]')?.getAttribute('content') || '{}';
  try { return { cognitoDomain: '', clientId: '', redirectUri: '', ...JSON.parse(raw) }; } catch { return { cognitoDomain: '', clientId: '', redirectUri: '' }; }
}

export const CFG = readConfig();
/** Local preview against DENTAL_MOCKS: no Cognito, the server accepts the token "dev". */
export const DEV = !CFG.clientId && ['localhost', '127.0.0.1'].includes(location.hostname);

const ss = sessionStorage;
const ls: Storage = (() => { try { localStorage.setItem('_t', '1'); localStorage.removeItem('_t'); return localStorage; } catch { return ss; } })();
type Pkce = { verifier: string; state: string; after: string; at: number };
const pk = {
  get(): Pkce | null { try { const v = JSON.parse(ls.getItem('svaraa_pkce') || 'null'); return v && Date.now() - v.at < 600000 ? v : null; } catch { return null; } },
  set(v: Pkce) { ls.setItem('svaraa_pkce', JSON.stringify(v)); },
  clear() { ls.removeItem('svaraa_pkce'); }
};

const b64url = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const never = () => new Promise<never>(() => {});

export async function login(): Promise<never> {
  leaveNow();
  const verifier = rand(); const state = rand();
  pk.set({ verifier, state, after: location.hash || '', at: Date.now() });
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({ response_type: 'code', client_id: CFG.clientId, redirect_uri: CFG.redirectUri,
    scope: 'openid email', code_challenge_method: 'S256', code_challenge: challenge, state });
  location.assign(CFG.cognitoDomain + '/oauth2/authorize?' + q);
  return never();
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(CFG.cognitoDomain + '/oauth2/token', { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CFG.clientId, ...params }) });
  if (!res.ok) throw new Error('token ' + res.status);
  const t = await res.json();
  ss.setItem('at', t.access_token); ss.setItem('exp', String(Date.now() + (t.expires_in - 60) * 1000));
  if (t.refresh_token) ss.setItem('rt', t.refresh_token);
}

export let signInProblem: ((msg: string) => void) | null = null;
export const onSignInProblem = (fn: (msg: string) => void) => { signInProblem = fn; };

let exchanging: Promise<void> | null = null;
export async function accessToken(): Promise<string> {
  if (DEV) return 'dev';
  const u = new URL(location.href);
  if (u.searchParams.get('code') || u.searchParams.get('error')) {
    if (!exchanging) exchanging = (async () => {
      const saved = pk.get(); const code = u.searchParams.get('code');
      const after = saved?.after || '';
      // Signed in from the classic page: finish here, then go back there.
      const backToClassic = after.startsWith('/app/classic');
      history.replaceState(null, '', backToClassic ? u.pathname : u.pathname + after); // never leave a used code in the URL
      pk.clear();
      try {
        if (!code || !saved || u.searchParams.get('state') !== saved.state) throw new Error('state mismatch');
        await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: CFG.redirectUri, code_verifier: saved.verifier });
        ss.removeItem('auth_retry');
        if (backToClassic) { location.replace(after); await never(); }
      } catch {
        ss.removeItem('at'); ss.removeItem('exp'); ss.removeItem('rt');
        if (!ss.getItem('auth_retry')) { ss.setItem('auth_retry', '1'); await login(); }
        ss.removeItem('auth_retry');
        signInProblem?.('Sign-in did not finish. Sign in again. If you opened this from an email or chat app, open the link in Safari or Chrome instead.');
        await never();
      }
    })();
    await exchanging;
  }
  if (ss.getItem('at') && Number(ss.getItem('exp')) > Date.now()) return ss.getItem('at') as string;
  if (ss.getItem('rt')) { try { await tokenRequest({ grant_type: 'refresh_token', refresh_token: ss.getItem('rt') as string }); return ss.getItem('at') as string; } catch { /* fall through */ } }
  return login();
}

export function signOut() {
  leaveNow();
  ss.removeItem('at'); ss.removeItem('exp'); ss.removeItem('rt'); ss.removeItem('auth_retry'); pk.clear();
  if (DEV) { location.reload(); return; }
  location.assign(CFG.cognitoDomain + '/logout?' + new URLSearchParams({ client_id: CFG.clientId, logout_uri: CFG.redirectUri }));
}

/** HIPAA automatic logoff: 15 minutes with no mouse, key, touch or scroll signs the user out. */
export const IDLE_MS = 15 * 60 * 1000;
export function startIdleLogoff() {
  let last = Date.now();
  for (const ev of ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove']) addEventListener(ev, () => { last = Date.now(); }, { passive: true, capture: true });
  if (DEV) return;
  setInterval(() => { if (Date.now() - last > IDLE_MS && ss.getItem('at')) signOut(); }, 30000);
}
