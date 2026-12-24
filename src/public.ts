import { Hono, type Context } from 'hono';
import { getSettings, ipKey, privacyText, recordVisit, retentionDays, throttle } from './db';
import { expiredPage, framePage, interstitialPage, notFoundPage, privacyPage, tooManyPage, usedPage, type LinkView } from './pages';
import { hashLinkPassword, isBot, now, safeEqual } from './util';

type Link = LinkView & { id: number; site_id: number | null; confirm: number; password_salt: string | null; archived_at: number | null };

const app = new Hono<{ Bindings: Env }>();

const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

function redirect(url: string) {
  return new Response(null, {
    status: 302,
    headers: { location: url, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

const getLink = (db: D1Database, slug: string) => db.prepare('SELECT * FROM links WHERE slug = ?1').bind(slug).first<Link>();

/** Сторінка для посилання, яке не можна відкрити, або null. */
function unavailable(link: Link | null): Response | null {
  if (!link || link.archived_at) return notFoundPage();
  if (link.expires_at != null && link.expires_at <= now()) return expiredPage();
  if (link.max_opens != null && link.opens >= link.max_opens) return usedPage();
  return null;
}

/** Візит пишемо у фоні. Помилка запису не заважає переадресації. */
function track(c: Context<{ Bindings: Env }>, linkId: number, siteId: number | null = null) {
  c.executionCtx.waitUntil(recordVisit(c.env, c.req.raw, { linkId, siteId }).catch((e) => console.error('visit write failed', String(e))));
}

app.get('/', (c) => c.redirect('/admin', 302));

app.get('/robots.txt', (c) => c.text('User-agent: *\nDisallow: /\n'));

app.get('/privacy', async (c) => {
  const s = await getSettings(c.env.DB);
  return html(privacyPage(privacyText(s)));
});

/** Свої сайти показуємо без переадресації: коротка адреса лишається в браузері, тож кожне повторне відкриття рахується.
 *  Чужі сайти зазвичай забороняють вбудовування — для них звичайна переадресація. */
type Own = { id: number; name: string } | null;
const findOwn = (db: D1Database, url: string) =>
  db
    .prepare(
      "SELECT s.id, COALESCE(s.label, s.name, s.host) AS name FROM site_hosts h JOIN sites s ON s.id = h.site_id WHERE h.host = ?1 AND s.status != 'pending'",
    )
    .bind(new URL(url).hostname.toLowerCase())
    .first<{ id: number; name: string }>();

function openTarget(url: string, title: string | null, own: Own) {
  if (!own) return redirect(url);
  return new Response(framePage(url, title || own.name), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; img-src 'self'; style-src 'self'; frame-src ${new URL(url).origin}; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

// Проміжної сторінки немає, крім посилань з паролем. Боти, HEAD і попереднє завантаження браузера спробу не витрачають.
app.get('/:slug', async (c) => {
  const link = await getLink(c.env.DB, c.req.param('slug'));
  const bad = unavailable(link);
  if (bad || !link) return bad!;
  if (link.password_hash) {
    const s = await getSettings(c.env.DB);
    return html(interstitialPage(link, { retentionDays: retentionDays(s) }));
  }
  const human =
    c.req.method === 'GET' && !isBot(c.req.header('user-agent')) && !c.req.header('sec-purpose') && !c.req.header('purpose');
  const own = await findOwn(c.env.DB, link.target_url);
  if (link.max_opens == null) {
    if (human) track(c, link.id, link.site_id ?? own?.id);
    return openTarget(link.target_url, link.title, own);
  }
  // Посилання з лімітом: превʼю месенджера отримує порожню сторінку, а не саму адресу.
  if (!human) return html('<!doctype html><meta name="robots" content="noindex"><title>Ссылка</title>');
  const row = await consume(c.env.DB, link.slug);
  if (!row) return unavailable(await getLink(c.env.DB, link.slug)) ?? usedPage();
  track(c, row.id, link.site_id ?? own?.id);
  return openTarget(row.target_url, link.title, own);
});

/** Єдиний атомарний запит: спробу списує тільки він. */
const consume = (db: D1Database, slug: string) =>
  db
    .prepare(
      `UPDATE links SET opens = opens + 1
       WHERE slug = ?1 AND archived_at IS NULL
         AND (expires_at IS NULL OR expires_at > unixepoch())
         AND (max_opens IS NULL OR opens < max_opens)
       RETURNING id, target_url`,
    )
    .bind(slug)
    .first<{ id: number; target_url: string }>();

app.post('/:slug/open', async (c) => {
  // Захист від чужих сторінок, які могли б «спалити» одноразове посилання.
  const origin = c.req.header('origin');
  if (origin && origin !== new URL(c.req.url).origin) return c.text('Forbidden', 403);

  const slug = c.req.param('slug');
  const link = await getLink(c.env.DB, slug);
  const bad = unavailable(link);
  if (bad || !link) return bad!;

  if (link.password_hash && link.password_salt) {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const password = typeof form.password === 'string' ? form.password.slice(0, 200) : '';
    if (!(await throttle(c.env.DB, `pw:${link.id}:${await ipKey(c.env.VISITOR_SECRET, c.req.raw)}`, 5, 600))) return tooManyPage();
    const ok = await safeEqual(await hashLinkPassword(c.env.LINK_SECRET, link.password_salt, password), link.password_hash);
    if (!ok) {
      const s = await getSettings(c.env.DB);
      return html(interstitialPage(link, { retentionDays: retentionDays(s), error: 'Неверный пароль. Проверьте раскладку и попробуйте ещё раз.' }), 403);
    }
  }

  const row = await consume(c.env.DB, slug);
  if (!row) return unavailable(await getLink(c.env.DB, slug)) ?? usedPage();

  const own = await findOwn(c.env.DB, row.target_url);
  track(c, row.id, link.site_id ?? own?.id);
  return openTarget(row.target_url, link.title, own);
});

export default app;
