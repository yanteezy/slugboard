import { Hono } from 'hono';
import { getSettings, retentionDays, setSettings, type Settings } from './db';
import { csvCell, hashLinkPassword, hostOf, isValidSlug, normalizeTarget, now, randomHex, randomSlug } from './util';
import { cleanup } from './cron';
import { applyApps, fetchApps, saveKey, syncWasmer, WASMER_TOKENS_URL, WasmerError } from './wasmer';

const api = new Hono<{ Bindings: Env }>();

type Body = Record<string, unknown>;
const bad = (error: string, status: 400 | 404 | 409 = 400) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const readJson = async (req: Request): Promise<Body> => {
  const t = await req.text();
  if (t.length > 20_000) throw new Error('too big');
  const v = t ? JSON.parse(t) : {};
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
};
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : null);

const LINK_COLS = `l.id, l.slug, l.target_url, l.title, l.max_opens, l.opens, l.expires_at, l.confirm,
  l.password_hash IS NOT NULL AS has_password, l.site_id, l.parent_id, l.archived_at, l.created_at,
  (SELECT COALESCE(s.label, s.name, s.host) FROM sites s WHERE s.id = l.site_id) AS site_name`;

type LinkRow = { id: number; slug: string; target_url: string; [k: string]: unknown };
const viewLink = (origin: string) => (l: LinkRow) => ({ ...l, short_url: `${origin}/${l.slug}`, host: hostOf(l.target_url) });

// ---------- загальне ----------

api.get('/me', async (c) => {
  const s = await getSettings(c.env.DB);
  return c.json({ origin: new URL(c.req.url).origin, auth_mode: c.env.AUTH_MODE, onboarding_done: s.onboarding_done === '1' });
});

api.get('/overview', async (c) => {
  const db = c.env.DB;
  // tz — зсув часового поясу браузера у хвилинах (UTC+2 → 120)
  const off = Math.max(-840, Math.min(840, parseInt(c.req.query('tz') ?? '0', 10) || 0)) * 60;
  const days = 14;
  const t = now();
  const today = Math.floor((t + off) / 86400);
  const since = (today - days + 1) * 86400 - off;
  const [totals, chart, links, top, recent] = await db.batch([
    db.prepare(
      `SELECT COUNT(*) AS visits,
         (SELECT COUNT(*) FROM (SELECT DISTINCT CAST((ts + ?2) / 86400 AS INTEGER), visitor_hash FROM visits WHERE ts >= ?1)) AS uniques
       FROM visits WHERE ts >= ?1`,
    ).bind(since, off),
    db.prepare(`SELECT CAST((ts + ?2) / 86400 AS INTEGER) AS day, COUNT(*) AS visits FROM visits WHERE ts >= ?1 GROUP BY day`).bind(since, off),
    db.prepare(
      `SELECT
         SUM(archived_at IS NULL AND (expires_at IS NULL OR expires_at > ?1) AND (max_opens IS NULL OR opens < max_opens)) AS active,
         SUM(archived_at IS NULL AND max_opens IS NOT NULL AND opens < max_opens AND (expires_at IS NULL OR expires_at > ?1)) AS pending
       FROM links`,
    ).bind(t),
    db.prepare(
      `SELECT l.id, l.slug, l.title, l.target_url, COUNT(*) AS visits FROM visits v JOIN links l ON l.id = v.link_id
       WHERE v.ts >= ?1 GROUP BY l.id ORDER BY visits DESC LIMIT 5`,
    ).bind(since),
    db.prepare(
      `SELECT v.ts, v.country, v.city, v.device, v.ip, l.slug, s.host AS site
       FROM visits v LEFT JOIN links l ON l.id = v.link_id LEFT JOIN sites s ON s.id = v.site_id
       ORDER BY v.id DESC LIMIT 8`,
    ),
  ]);
  const byDay = new Map((chart.results as { day: number; visits: number }[]).map((r) => [r.day, r.visits]));
  const origin = new URL(c.req.url).origin;
  const tot = totals.results[0] as { visits: number; uniques: number };
  const lk = links.results[0] as { active: number | null; pending: number | null };
  return c.json({
    visits: tot.visits,
    uniques: tot.uniques,
    active_links: lk.active ?? 0,
    pending_onetime: lk.pending ?? 0,
    // день — це початок локальної доби в unix-секундах, браузер форматує сам
    chart: Array.from({ length: days }, (_, i) => {
      const d = today - days + 1 + i;
      return { day: d * 86400 - off, visits: byDay.get(d) ?? 0 };
    }),
    top: (top.results as LinkRow[]).map(viewLink(origin)),
    recent: recent.results,
  });
});

// ---------- посилання ----------

api.get('/links', async (c) => {
  const tab = c.req.query('tab') ?? 'all';
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const where = ['1=1'];
  if (tab === 'archive') where.push('l.archived_at IS NOT NULL');
  else {
    where.push('l.archived_at IS NULL');
    if (tab === 'permanent') where.push('l.max_opens IS NULL');
    if (tab === 'onetime') where.push('l.max_opens IS NOT NULL');
  }
  const params: unknown[] = [];
  const siteId = int(c.req.query('site_id'));
  if (siteId) where.push(`l.site_id = ?${params.push(siteId)}`);
  if (q) {
    const n = params.push(`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
    where.push(`(l.slug LIKE ?${n} ESCAPE '\\' OR l.target_url LIKE ?${n} ESCAPE '\\' OR IFNULL(l.title, '') LIKE ?${n} ESCAPE '\\')`);
  }
  const stmt = c.env.DB.prepare(
    `SELECT ${LINK_COLS}, IFNULL(v.n, 0) AS visits, v.last AS last_visit
     FROM links l LEFT JOIN (SELECT link_id, COUNT(*) AS n, MAX(ts) AS last FROM visits WHERE link_id IS NOT NULL GROUP BY link_id) v ON v.link_id = l.id
     WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 500`,
  );
  const { results } = await (params.length ? stmt.bind(...params) : stmt).all<LinkRow>();
  return c.json({ links: results.map(viewLink(new URL(c.req.url).origin)) });
});

/** Спільна перевірка полів для створення й зміни. */
async function linkFields(env: Env, b: Body, selfHost: string, creating: boolean) {
  const f: Record<string, unknown> = {};
  if (creating || 'target_url' in b) {
    const t = normalizeTarget(b.target_url, selfHost);
    if ('error' in t) return { error: t.error };
    f.target_url = t.url;
  }
  if ('title' in b) f.title = str(b.title, 200) || null;
  if ('max_opens' in b) {
    const m = b.max_opens == null || b.max_opens === '' ? null : int(b.max_opens);
    if (m !== null && (m < 1 || m > 1000)) return { error: 'Число открытий должно быть от 1 до 1000.' };
    if (b.max_opens != null && b.max_opens !== '' && m === null) return { error: 'Число открытий должно быть от 1 до 1000.' };
    f.max_opens = m;
  }
  if ('expires_in' in b) {
    const e = b.expires_in == null || b.expires_in === '' ? null : int(b.expires_in);
    if (e !== null && (e < 60 || e > 366 * 86400)) return { error: 'Срок действия — от минуты до года.' };
    f.expires_at = e === null ? null : now() + e;
  }
  if ('confirm' in b) f.confirm = b.confirm ? 1 : 0;
  if ('password' in b) {
    if (b.password == null || b.password === '') {
      f.password_salt = null;
      f.password_hash = null;
    } else {
      const p = typeof b.password === 'string' ? b.password : '';
      if (!p || p.length > 200) return { error: 'Пароль должен быть от 1 до 200 символов.' };
      const salt = randomHex(16);
      f.password_salt = salt;
      f.password_hash = await hashLinkPassword(env.LINK_SECRET, salt, p);
    }
  }
  if ('site_id' in b) f.site_id = b.site_id == null ? null : int(b.site_id);
  if ('slug' in b && b.slug != null && b.slug !== '') {
    const s = str(b.slug, 64)!;
    if (!isValidSlug(s)) return { error: 'Короткий адрес: латинские буквы, цифры, «-» и «_», до 64 символов. Служебные слова заняты.' };
    f.slug = s;
  }
  if ('archived' in b) f.archived_at = b.archived ? now() : null;
  return { fields: f };
}

const isUnique = (e: unknown) => /UNIQUE/i.test(String(e));

api.post('/links', async (c) => {
  const b = await readJson(c.req.raw);
  let parentId: number | null = null;
  if (b.parent_id != null) {
    // Саб-посилання бере адресу й сайт у батьківського; вкладеність лише в один рівень.
    const p = await c.env.DB.prepare('SELECT id, parent_id, target_url, site_id FROM links WHERE id = ?1')
      .bind(int(b.parent_id))
      .first<{ id: number; parent_id: number | null; target_url: string; site_id: number | null }>();
    if (!p) return bad('Основная ссылка не найдена.', 404);
    parentId = p.parent_id ?? p.id;
    b.target_url = p.target_url;
    b.site_id = p.site_id;
  }
  const r = await linkFields(c.env, b, new URL(c.req.url).hostname, true);
  if ('error' in r) return bad(r.error!);
  const f = r.fields;
  if (f.max_opens != null) f.confirm = 1; // месенджери відкривають посилання заради прев'ю
  if (parentId) f.parent_id = parentId;
  if (f.site_id == null) {
    // Посилання на свій сайт одразу належить йому: назва в списку й статистика сайту.
    const h = await c.env.DB.prepare('SELECT site_id FROM site_hosts WHERE host = ?1').bind(hostOf(String(f.target_url))).first<{ site_id: number }>();
    if (h) f.site_id = h.site_id;
  }
  const custom = typeof f.slug === 'string';
  for (let i = 0; i < 5; i++) {
    if (!custom) f.slug = randomSlug(8);
    const cols = Object.keys(f);
    try {
      const row = await c.env.DB.prepare(
        `INSERT INTO links (${cols.join(', ')}) VALUES (${cols.map((_, j) => `?${j + 1}`).join(', ')}) RETURNING id`,
      )
        .bind(...cols.map((k) => f[k]))
        .first<{ id: number }>();
      const link = await c.env.DB.prepare(`SELECT ${LINK_COLS}, 0 AS visits FROM links l WHERE l.id = ?1`).bind(row!.id).first<LinkRow>();
      return c.json({ link: viewLink(new URL(c.req.url).origin)(link!) }, 201);
    } catch (e) {
      if (!isUnique(e)) throw e;
      if (custom) return bad('Такой короткий адрес уже занят. Придумайте другой.', 409);
    }
  }
  return bad('Не удалось подобрать адрес. Попробуйте ещё раз.', 409);
});

api.patch('/links/:id', async (c) => {
  const id = int(c.req.param('id'));
  const b = await readJson(c.req.raw);
  const r = await linkFields(c.env, b, new URL(c.req.url).hostname, false);
  if ('error' in r) return bad(r.error!);
  const f = r.fields;
  const cur = await c.env.DB.prepare('SELECT max_opens FROM links WHERE id = ?1').bind(id).first<{ max_opens: number | null }>();
  if (!cur) return bad('Ссылка не найдена.', 404);
  if ((f.max_opens !== undefined ? f.max_opens : cur.max_opens) != null) f.confirm = 1;
  const cols = Object.keys(f);
  if (!cols.length) return c.json({ ok: true });
  try {
    const upd = c.env.DB.prepare(`UPDATE links SET ${cols.map((k, j) => `${k} = ?${j + 2}`).join(', ')} WHERE id = ?1`).bind(id, ...cols.map((k) => f[k]));
    // Саб-посилання завжди ведуть туди ж, куди основне.
    await c.env.DB.batch(
      f.target_url ? [upd, c.env.DB.prepare('UPDATE links SET target_url = ?2 WHERE parent_id = ?1').bind(id, f.target_url)] : [upd],
    );
  } catch (e) {
    if (isUnique(e)) return bad('Такой короткий адрес уже занят. Придумайте другой.', 409);
    throw e;
  }
  return c.json({ ok: true });
});

api.delete('/links/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM links WHERE id = ?1').bind(int(c.req.param('id'))).run();
  return c.json({ ok: true });
});

// ---------- відвідувачі ----------

function visitFilter(c: { req: { query: (k: string) => string | undefined } }) {
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `?${args.length}`));
  };
  const link = int(c.req.query('link_id'));
  const site = int(c.req.query('site_id'));
  const from = int(c.req.query('from'));
  const to = int(c.req.query('to'));
  if (link != null) add('v.link_id = ?', link);
  if (site != null) add('v.site_id = ?', site);
  if (from != null) add('v.ts >= ?', from);
  if (to != null) add('v.ts < ?', to);
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

const JOURNAL = `SELECT v.id, v.ts, v.path, v.ip, v.country, v.city, v.device, v.os, v.browser, v.referrer_host,
  l.slug, l.title AS link_title, s.host AS site
  FROM visits v LEFT JOIN links l ON l.id = v.link_id LEFT JOIN sites s ON s.id = v.site_id`;

api.get('/visits', async (c) => {
  const db = c.env.DB;
  const f = visitFilter(c);
  const before = int(c.req.query('before'));
  const jw = [f.sql || 'WHERE 1=1', before != null ? `AND v.id < ${before}` : ''].join(' ');
  const group = (col: string) => db.prepare(`SELECT ${col} AS k, COUNT(*) AS n FROM visits v ${f.sql} GROUP BY k ORDER BY n DESC LIMIT 8`).bind(...f.args);
  const [journal, devices, countries, refs, total] = await db.batch([
    db.prepare(`${JOURNAL} ${jw} ORDER BY v.id DESC LIMIT 50`).bind(...f.args),
    group('v.device'),
    group('v.country'),
    group('v.referrer_host'),
    db.prepare(`SELECT COUNT(*) AS n FROM visits v ${f.sql}`).bind(...f.args),
  ]);
  return c.json({
    visits: journal.results,
    devices: devices.results,
    countries: countries.results,
    referrers: refs.results,
    total: (total.results[0] as { n: number }).n,
  });
});

api.get('/visits.csv', async (c) => {
  const f = visitFilter(c);
  // shortcut: до 5000 рядків за раз через ліміт CPU 10 мс; для більшого — вибирати період.
  const { results } = await c.env.DB.prepare(`${JOURNAL} ${f.sql} ORDER BY v.id DESC LIMIT 5000`)
    .bind(...f.args)
    .all<Record<string, unknown>>();
  const cols = ['ts', 'slug', 'site', 'path', 'country', 'city', 'device', 'os', 'browser', 'referrer_host', 'ip'];
  const head = ['Время (UTC)', 'Ссылка', 'Сайт', 'Страница', 'Страна', 'Город', 'Устройство', 'Система', 'Браузер', 'Откуда', 'IP'];
  const lines = [head.map(csvCell).join(',')].concat(
    results.map((r) => cols.map((k) => csvCell(k === 'ts' ? new Date(Number(r.ts) * 1000).toISOString().replace('T', ' ').slice(0, 19) : r[k])).join(',')),
  );
  return new Response('\ufeff' + lines.join('\r\n'), {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="visits.csv"' },
  });
});

/** Стирає всі візити порціями. done=false — лишилося ще, треба повторити. */
api.delete('/visits', async (c) => {
  const deleted = await cleanup(c.env, -1); // зріз на добу вперед = усі записи
  return c.json({ deleted, done: deleted < 100_000 });
});

// ---------- сайти ----------

api.get('/sites', async (c) => {
  const db = c.env.DB;
  const [sites, s] = await Promise.all([
    db
      .prepare(
        `SELECT s.*, (SELECT json_group_array(host) FROM site_hosts WHERE site_id = s.id) AS hosts,
           IFNULL(v.n, 0) AS visits, IFNULL(v.u, 0) AS uniq, IFNULL(v.d, 0) AS day, v.last AS last_visit,
           (SELECT slug FROM links WHERE site_id = s.id AND archived_at IS NULL AND max_opens IS NULL ORDER BY id LIMIT 1) AS link_slug
         FROM sites s
         LEFT JOIN (SELECT site_id, COUNT(*) AS n, COUNT(DISTINCT visitor_hash) AS u, SUM(ts > unixepoch() - 86400) AS d, MAX(ts) AS last
                    FROM visits WHERE site_id IS NOT NULL GROUP BY site_id) v ON v.site_id = s.id
         ORDER BY s.status = 'hidden', s.is_new DESC, s.name COLLATE NOCASE, s.host`,
      )
      .all<Record<string, unknown>>(),
    getSettings(db),
  ]);
  const origin = new URL(c.req.url).origin;
  return c.json({
    sites: sites.results.map((r) => ({ ...r, hosts: JSON.parse(String(r.hosts ?? '[]')), link_url: r.link_slug ? `${origin}/${r.link_slug}` : null })),
    wasmer: wasmerState(s),
    script: `<script defer src="${origin}/s.js"></script>`,
  });
});

api.post('/sites', async (c) => {
  const b = await readJson(c.req.raw);
  const t = normalizeTarget(b.host, new URL(c.req.url).hostname);
  if ('error' in t) return bad(t.error);
  const host = new URL(t.url).hostname.toLowerCase();
  const db = c.env.DB;
  if (await db.prepare('SELECT 1 FROM site_hosts WHERE host = ?1').bind(host).first()) return bad('Этот сайт уже есть в списке.', 409);
  await db.batch([
    db.prepare(`INSERT INTO sites (host, name, source, status) VALUES (?1, ?2, 'manual', 'approved')`).bind(host, str(b.name, 100) || null),
    db.prepare(`INSERT INTO site_hosts (host, site_id) SELECT ?1, MAX(id) FROM sites WHERE host = ?1 AND source = 'manual'`).bind(host),
  ]);
  return c.json({ ok: true }, 201);
});

api.patch('/sites/:id', async (c) => {
  const id = int(c.req.param('id'));
  const b = await readJson(c.req.raw);
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [];
  if (b.status === 'approved' || b.status === 'hidden') stmts.push(db.prepare('UPDATE sites SET status = ?2, is_new = 0 WHERE id = ?1').bind(id, b.status));
  if ('name' in b) stmts.push(db.prepare('UPDATE sites SET name = ?2 WHERE id = ?1').bind(id, str(b.name, 100) || null));
  // власна назва; синхронізація Wasmer її не чіпає, порожнє значення повертає назву з Wasmer
  if ('label' in b) stmts.push(db.prepare('UPDATE sites SET label = ?2 WHERE id = ?1').bind(id, str(b.label, 100) || null));
  if (b.seen) stmts.push(db.prepare('UPDATE sites SET is_new = 0 WHERE id = ?1').bind(id));
  if (stmts.length) await db.batch(stmts);
  return c.json({ ok: true });
});

api.delete('/sites/:id', async (c) => {
  const id = int(c.req.param('id'));
  const site = await c.env.DB.prepare('SELECT source FROM sites WHERE id = ?1').bind(id).first<{ source: string }>();
  if (!site) return bad('Сайт не найден.', 404);
  // Сайт із Wasmer повернувся б із наступною синхронізацією, тому його лише ховаємо.
  if (site.source === 'wasmer') return bad('Сайты из Wasmer можно только скрыть.', 409);
  await c.env.DB.prepare('DELETE FROM sites WHERE id = ?1').bind(id).run();
  return c.json({ ok: true });
});

// ---------- налаштування та Wasmer ----------

function wasmerState(s: Settings) {
  return {
    connected: !!s.wasmer_key,
    connected_at: Number(s.wasmer_connected_at) || null,
    synced_at: Number(s.wasmer_synced_at) || null,
    error: s.wasmer_error || null,
    tokens_url: WASMER_TOKENS_URL,
  };
}

api.get('/settings', async (c) => {
  const s = await getSettings(c.env.DB);
  return c.json({
    retention_days: retentionDays(s),
    auto_links: s.auto_links === '1',
    wasmer: wasmerState(s),
  });
});

api.put('/settings', async (c) => {
  const b = await readJson(c.req.raw);
  const v: Partial<Settings> = {};
  if ('retention_days' in b) {
    const d = int(b.retention_days);
    if (d == null || d < 1 || d > 365) return bad('Срок хранения — от 1 до 365 дней.');
    v.retention_days = String(d);
  }
  if ('auto_links' in b) v.auto_links = b.auto_links ? '1' : '0';
  if ('onboarding_done' in b) v.onboarding_done = b.onboarding_done ? '1' : '0';
  await setSettings(c.env.DB, v);
  return c.json({ ok: true });
});

const wasmerMessage = (kind: string) =>
  kind === 'invalid'
    ? 'Wasmer не принял ключ. Создайте новый и вставьте его сюда.'
    : 'Wasmer сейчас не отвечает. Ссылки работают как обычно, попробуйте позже.';

/** Перевіряє ключ і показує, що знайдено. Ключ тут не зберігається. */
api.post('/wasmer/check', async (c) => {
  const key = str((await readJson(c.req.raw)).key, 500);
  if (!key) return bad('Вставьте ключ из Wasmer.');
  try {
    const { apps } = await fetchApps(key);
    return c.json({ apps: apps.map((a) => ({ id: a.id, name: a.name, host: a.hosts[0] })) });
  } catch (e) {
    return bad(wasmerMessage(e instanceof WasmerError ? e.kind : 'unavailable'));
  }
});

/** Зберігає ключ (зашифрованим) та імпортує сайти. exclude — id, які не треба показувати. */
api.post('/wasmer/connect', async (c) => {
  const b = await readJson(c.req.raw);
  const key = str(b.key, 500);
  if (!key) return bad('Вставьте ключ из Wasmer.');
  const exclude = new Set(Array.isArray(b.exclude) ? b.exclude.filter((x): x is string => typeof x === 'string') : []);
  try {
    const { account, apps } = await fetchApps(key);
    await saveKey(c.env, key, account);
    await applyApps(c.env, apps, { firstImport: true, hideIds: exclude });
    await setSettings(c.env.DB, { wasmer_synced_at: String(now()) });
    return c.json({ ok: true, count: apps.length - exclude.size });
  } catch (e) {
    if (e instanceof WasmerError) return bad(wasmerMessage(e.kind));
    throw e;
  }
});

api.post('/wasmer/sync', async (c) => {
  const r = await syncWasmer(c.env);
  if (!r.ok) return bad(r.error === 'not_connected' ? 'Wasmer ещё не подключён.' : wasmerMessage(r.error!));
  return c.json(r);
});

api.delete('/wasmer', async (c) => {
  // Видаляємо лише ключ. Сайти й статистика лишаються.
  await setSettings(c.env.DB, { wasmer_key: '', wasmer_error: '', wasmer_connected_at: '' });
  return c.json({ ok: true });
});

api.onError((e, c) => {
  if (e instanceof SyntaxError || String(e).includes('too big')) return bad('Не удалось прочитать данные. Обновите страницу и попробуйте снова.');
  console.error('api error', String(e));
  return c.json({ error: 'Что-то пошло не так. Обновите страницу и попробуйте снова.' }, 500);
});

export default api;
