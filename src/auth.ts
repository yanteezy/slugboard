import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ipKey, throttle } from './db';
import { hmacHex, now, safeEqual } from './util';

const COOKIE = 'slugboard_session';
const SESSION_TTL = 7 * 24 * 3600;

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export type AuthResult = 'ok' | 'unauthorized' | 'closed';

/** Перевірка входу. Якщо вхід не налаштовано, адмінка закрита. */
export async function checkAuth(env: Env, req: Request): Promise<AuthResult> {
  if (env.AUTH_MODE === 'access') {
    const team = (env.ACCESS_TEAM_DOMAIN ?? '').replace(/\/+$/, '');
    if (!team.startsWith('https://') || !env.ACCESS_AUD) return 'closed';
    const token = req.headers.get('cf-access-jwt-assertion');
    if (!token) return 'unauthorized';
    let jwks = jwksCache.get(team);
    if (!jwks) jwksCache.set(team, (jwks = createRemoteJWKSet(new URL(`${team}/cdn-cgi/access/certs`))));
    try {
      // jose перевіряє підпис, aud, iss і exp
      await jwtVerify(token, jwks, { issuer: team, audience: env.ACCESS_AUD, algorithms: ['RS256'] });
      return 'ok';
    } catch {
      return 'unauthorized';
    }
  }
  if (env.AUTH_MODE === 'key') {
    if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 32) return 'closed';
    const cookie = readCookie(req, COOKIE);
    return cookie && (await verifySession(env.ADMIN_KEY, cookie)) ? 'ok' : 'unauthorized';
  }
  return 'closed';
}

function readCookie(req: Request, name: string): string | null {
  const m = (req.headers.get('cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

async function verifySession(key: string, value: string) {
  const [v, exp, sig] = value.split('.');
  if (v !== 'v1' || !/^\d+$/.test(exp) || Number(exp) < now()) return false;
  return safeEqual(sig ?? '', await hmacHex(key, `session|${exp}`));
}

export async function sessionCookie(key: string) {
  const exp = now() + SESSION_TTL;
  const sig = await hmacHex(key, `session|${exp}`);
  return `${COOKIE}=v1.${exp}.${sig}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`;
}

export const clearCookie = `${COOKIE}=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

/** 'ok' | 'wrong' | 'throttled' */
export async function tryLogin(env: Env, req: Request, key: string): Promise<'ok' | 'wrong' | 'throttled'> {
  if (!(await throttle(env.DB, 'login:' + (await ipKey(env.VISITOR_SECRET, req)), 10, 15 * 60))) return 'throttled';
  return env.ADMIN_KEY && (await safeEqual(key, env.ADMIN_KEY)) ? 'ok' : 'wrong';
}

/** Для запитів, що змінюють дані: Origin має збігатися з адресою панелі. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  return !!origin && origin === new URL(req.url).origin;
}
