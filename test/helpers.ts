import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../src/index';
import { sessionCookie } from '../src/auth';

export const ORIGIN = 'https://slugboard.test';
export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

/** Виклик Worker з очікуванням фонових задач (waitUntil). */
export async function call(path: string, init: RequestInit & { env?: Partial<Env> } = {}) {
  const { env: over, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (!headers.has('user-agent')) headers.set('user-agent', BROWSER_UA);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(ORIGIN + path, { ...rest, headers }), { ...env, ...over } as Env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

let cookie = '';
/** Запит до API адмінки з входом. */
export async function admin(path: string, method = 'GET', body?: unknown) {
  cookie ||= (await sessionCookie(env.ADMIN_KEY)).split(';')[0];
  return call('/admin/api' + path, {
    method,
    headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function insertLink(slug: string, extra: Record<string, unknown> = {}) {
  const f: Record<string, unknown> = { slug, target_url: 'https://example.com/secret/path?x=1', ...extra };
  const cols = Object.keys(f);
  const r = await env.DB.prepare(`INSERT INTO links (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) RETURNING id`)
    .bind(...cols.map((k) => f[k]))
    .first<{ id: number }>();
  return r!.id;
}

export const opensOf = async (slug: string) => (await env.DB.prepare('SELECT opens FROM links WHERE slug = ?').bind(slug).first<{ opens: number }>())!.opens;
export const visitsOf = async (linkId: number) =>
  (await env.DB.prepare('SELECT COUNT(*) AS n FROM visits WHERE link_id = ?').bind(linkId).first<{ n: number }>())!.n;
