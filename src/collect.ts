import { Hono } from 'hono';
import { recordVisit } from './db';
import { isBot, now } from './util';

const app = new Hono<{ Bindings: Env }>();

export const MAX_PENDING = 50;
const MAX_BODY = 2048;

// До 2 КБ, без залежностей. Не надсилає нічого за GPC або Do Not Track. Підтримує SPA.
const script = (endpoint: string) =>
  `(function(){var n=navigator,w=window,d=document;if(n.globalPrivacyControl||n.doNotTrack=="1"||w.doNotTrack=="1"||!n.sendBeacon)return;` +
  `var u=${JSON.stringify(endpoint)},l,f=1;function s(){var p=location.pathname;if(p===l)return;l=p;` +
  `n.sendBeacon(u,JSON.stringify({p:p,r:f?d.referrer:""}));f=0}var h=history;["pushState","replaceState"].forEach(function(k){var o=h[k];` +
  `h[k]=function(){var r=o.apply(this,arguments);s();return r}});w.addEventListener("popstate",s);s()})();`;

app.get('/s.js', (c) =>
  c.body(script(new URL('/c', c.req.url).toString()), 200, {
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=3600',
  }),
);

// shortcut: обмеження частоти в пам'яті одного ізолята, не глобальне; за зловживань перейти на Rate Limiting binding.
const hits = new Map<string, { n: number; reset: number }>();
function allow(key: string, limit = 60): boolean {
  const t = Date.now();
  if (hits.size > 5000) hits.clear();
  const h = hits.get(key);
  if (!h || h.reset < t) {
    hits.set(key, { n: 1, reset: t + 60_000 });
    return true;
  }
  return ++h.n <= limit;
}

app.post('/c', async (c) => {
  const ok = () => c.body(null, 204);
  const req = c.req.raw;
  // Сайт визначаємо лише за Origin, а не за тілом запиту.
  const origin = c.req.header('origin');
  if (!origin) return ok();
  let host: string;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return ok();
    host = u.hostname.toLowerCase();
  } catch {
    return ok();
  }
  if (c.req.header('sec-gpc') === '1' || c.req.header('dnt') === '1') return ok();
  if (isBot(c.req.header('user-agent'))) return ok();
  if (Number(c.req.header('content-length') ?? 0) > MAX_BODY) return c.body(null, 413);
  if (!allow(c.req.header('cf-connecting-ip') ?? '')) return c.body(null, 429);

  const text = await req.text();
  if (text.length > MAX_BODY) return c.body(null, 413);
  let body: { p?: unknown; r?: unknown } = {};
  try {
    body = JSON.parse(text) ?? {};
  } catch {
    return c.body(null, 400);
  }

  const db = c.env.DB;
  const site = await db
    .prepare('SELECT s.id, s.status FROM site_hosts h JOIN sites s ON s.id = h.site_id WHERE h.host = ?1')
    .bind(host)
    .first<{ id: number; status: string }>();

  if (!site) {
    // Невідомий домен: додаємо як «Ожидает», не більше MAX_PENDING. Візит не пишемо.
    c.executionCtx.waitUntil(
      db
        .batch([
          db
            .prepare(
              `INSERT INTO sites (host, source, status)
               SELECT ?1, 'script', 'pending'
               WHERE NOT EXISTS (SELECT 1 FROM site_hosts WHERE host = ?1)
                 AND (SELECT COUNT(*) FROM sites WHERE status = 'pending') < ?2`,
            )
            .bind(host, MAX_PENDING),
          db.prepare('INSERT OR IGNORE INTO site_hosts (host, site_id) SELECT ?1, id FROM sites WHERE host = ?1 AND source = \'script\' ORDER BY id DESC LIMIT 1').bind(host),
        ])
        .then(() => undefined)
        .catch((e) => console.error('pending site failed', String(e))),
    );
    return ok();
  }
  if (site.status !== 'approved') return ok();

  const ref = typeof body.r === 'string' ? body.r : '';
  let ownRef = false;
  try {
    ownRef = new URL(ref).hostname === host;
  } catch {}
  const t = now();
  c.executionCtx.waitUntil(
    Promise.all([
      recordVisit(c.env, req, { siteId: site.id, path: body.p, referrer: ownRef ? '' : ref }),
      // «Статистика работает»: оновлюємо не частіше разу на годину, щоб не множити записи.
      db.prepare('UPDATE sites SET last_seen_at = ?2 WHERE id = ?1 AND (last_seen_at IS NULL OR last_seen_at < ?2 - 3600)').bind(site.id, t).run(),
    ])
      .then(() => undefined)
      .catch((e) => console.error('collect failed', String(e))),
  );
  return ok();
});

export default app;
