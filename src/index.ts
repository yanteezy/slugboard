import { Hono } from 'hono';
import api from './api';
import { checkAuth, clearCookie, sameOrigin, sessionCookie, tryLogin } from './auth';
import collect from './collect';
import { scheduled } from './cron';
import { closedPage, loginPage } from './pages';
import pub from './public';

const app = new Hono<{ Bindings: Env }>();

const CSP_ADMIN =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
// Форма проміжної сторінки переадресовує на чужий сайт, тому form-action ширший.
const CSP_PUBLIC =
  "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https: http:";

app.use('*', async (c, next) => {
  await next();
  const res = new Response(c.res.body, c.res); // відповіді ASSETS мають незмінні заголовки
  const h = res.headers;
  h.set('x-content-type-options', 'nosniff');
  h.set('x-frame-options', 'DENY');
  h.set('x-robots-tag', 'noindex, nofollow');
  // same-origin, а не no-referrer: інакше браузер шле форми з Origin: null і перевірка походження їх відхиляє.
  // Чужим сайтам адреса не передається; переадресація сама ставить no-referrer.
  if (!h.has('referrer-policy')) h.set('referrer-policy', 'same-origin');
  if ((h.get('content-type') ?? '').includes('text/html') && !h.has('content-security-policy')) h.set('content-security-policy', c.req.path.startsWith('/admin') ? CSP_ADMIN : CSP_PUBLIC);
  c.res = res;
});

const html = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...extra } });

// ---------- статика: шрифти, стилі, збірка адмінки ----------
app.get('/assets/*', (c) => c.env.ASSETS.fetch(c.req.raw));
app.get('/favicon.ico', (c) => c.env.ASSETS.fetch(new Request(new URL('/favicon.svg', c.req.url))));

// ---------- вхід ----------
app.get('/admin/login', async (c) => {
  if (c.env.AUTH_MODE !== 'key') return c.redirect('/admin', 302);
  return html(loginPage());
});

app.post('/admin/login', async (c) => {
  if (c.env.AUTH_MODE !== 'key' || !c.env.ADMIN_KEY || c.env.ADMIN_KEY.length < 32) return closedPage();
  if (!sameOrigin(c.req.raw)) return c.text('Forbidden', 403);
  const form = await c.req.parseBody();
  const key = typeof form.key === 'string' ? form.key.slice(0, 500) : '';
  const r = await tryLogin(c.env, c.req.raw, key);
  if (r === 'throttled') return html(loginPage('Слишком много попыток. Подождите 15 минут.'), 429);
  if (r === 'wrong') return html(loginPage('Ключ не подошёл. Проверьте, что скопировали его целиком.'), 401);
  return new Response(null, { status: 303, headers: { location: '/admin', 'set-cookie': await sessionCookie(c.env.ADMIN_KEY) } });
});

app.post('/admin/logout', (c) => {
  if (!sameOrigin(c.req.raw)) return c.text('Forbidden', 403);
  return new Response(null, { status: 303, headers: { location: '/admin/login', 'set-cookie': clearCookie } });
});

// ---------- API адмінки: завжди з перевіркою входу ----------
app.use('/admin/api/*', async (c, next) => {
  const r = await checkAuth(c.env, c.req.raw);
  if (r === 'closed') return c.json({ error: 'Вход в панель не настроен.' }, 503);
  if (r !== 'ok') return c.json({ error: 'Нужно войти заново.' }, 401);
  if (!['GET', 'HEAD'].includes(c.req.method) && !sameOrigin(c.req.raw)) return c.json({ error: 'Запрос отклонён.' }, 403);
  c.header('cache-control', 'no-store');
  await next();
});
app.route('/admin/api', api);
app.all('/admin/api/*', (c) => c.json({ error: 'Не найдено.' }, 404));

// ---------- сторінки адмінки (SPA) ----------
app.get('/admin/*', async (c) => {
  const r = await checkAuth(c.env, c.req.raw);
  if (r === 'closed') return closedPage();
  if (r !== 'ok') return c.env.AUTH_MODE === 'key' ? c.redirect('/admin/login', 302) : c.text('Forbidden', 403);
  const res = await c.env.ASSETS.fetch(new Request(new URL('/', c.req.url)));
  return new Response(res.body, { status: res.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
});
app.get('/admin', (c) => c.redirect('/admin/', 302));

// ---------- публічне ----------
app.route('/', collect);
app.route('/', pub);

export default {
  fetch: app.fetch,
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(scheduled(env));
  },
} satisfies ExportedHandler<Env>;
