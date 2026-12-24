// Синхронізація з Wasmer. Лише запити на читання: панель нічого не змінює у Wasmer.
// Поля звірено з інтроспекцією registry.wasmer.io/graphql і запитами `wasmer app list`
// (GetCurrentUserWithApps, GetNamespaceApps у wasmerio/wasmer lib/backend-api).
import { getSettings, setSettingsStmts, type Settings } from './db';
import { decrypt, encrypt, now, randomSlug, slugify } from './util';

export const WASMER_API = 'https://registry.wasmer.io/graphql';
export const WASMER_TOKENS_URL = 'https://dashboard.wasmer.io/me/access-tokens';

export type WasmerApp = { id: string; name: string; hosts: string[] };
export class WasmerError extends Error {
  constructor(public kind: 'invalid' | 'unavailable') {
    super(kind);
  }
}
type Fetch = typeof fetch;

const APP_FIELDS = `pageInfo { hasNextPage endCursor }
  edges { node { id name url deleted domains(sortBy: NEWEST, first: 20) { edges { node { hostname state } } } } }`;

const VIEWER_Q = `query ($after: String) { viewer { username
  apps(first: 50, after: $after) { ${APP_FIELDS} }
  namespaces(first: 50) { edges { node { name } } } } }`;

const NAMESPACE_Q = `query ($name: String!, $after: String) { getNamespace(name: $name) { apps(first: 50, after: $after) { ${APP_FIELDS} } } }`;

type AppConn = {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  edges: { node: { id: string; name: string; url: string; deleted: boolean; domains: { edges: { node: { hostname: string; state?: string } }[] } } }[];
};

async function gql<T>(f: Fetch, key: string, query: string, variables: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await f(WASMER_API, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'user-agent': 'slugboard-panel' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new WasmerError('unavailable');
  }
  if (res.status === 401 || res.status === 403) throw new WasmerError('invalid');
  if (!res.ok) throw new WasmerError('unavailable');
  const json = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null;
  if (!json) throw new WasmerError('unavailable');
  if (json.errors?.length) {
    throw new WasmerError(json.errors.some((e) => /auth|token|login|permission|credential/i.test(e.message)) ? 'invalid' : 'unavailable');
  }
  return json.data as T;
}

function collect(conn: AppConn, into: Map<string, WasmerApp>) {
  for (const { node } of conn.edges) {
    if (!node || node.deleted) continue;
    // той самий застосунок може прийти і з акаунта, і з простору імен — об'єднуємо адреси
    // Неперевірений домен ще не відкривається: не беремо його ні головним, ні в адреси сайту.
    const doms = (node.domains?.edges ?? []).map((d) => d.node).filter((d) => d?.hostname);
    const bad = new Set(doms.filter((d) => d.state === 'UNVERIFIED').map((d) => d.hostname.toLowerCase()));
    const hosts = new Set<string>();
    try {
      const h = new URL(node.url).hostname.toLowerCase();
      if (!bad.has(h)) hosts.add(h);
    } catch {}
    for (const d of doms) if (!bad.has(d.hostname.toLowerCase())) hosts.add(d.hostname.toLowerCase());
    for (const h of into.get(node.id)?.hosts ?? []) hosts.add(h);
    if (hosts.size) into.set(node.id, { id: node.id, name: node.name, hosts: [...hosts] });
  }
}

/** Усі застосунки акаунта й доступних просторів імен, з пагінацією. */
export async function fetchApps(key: string, f: Fetch = fetch): Promise<{ account: string; apps: WasmerApp[] }> {
  const apps = new Map<string, WasmerApp>();
  let budget = 40; // запас під ліміт 50 зовнішніх запитів на виклик
  let after: string | null = null;
  let account = '';
  let namespaces: string[] = [];
  do {
    type V = { viewer: { username: string; apps: AppConn; namespaces: { edges: { node: { name: string } }[] } } | null };
    const data: V = await gql<V>(f, key, VIEWER_Q, { after });
    if (!data?.viewer) throw new WasmerError('invalid');
    account = data.viewer.username;
    if (!after) namespaces = data.viewer.namespaces.edges.map((e) => e.node.name);
    collect(data.viewer.apps, apps);
    after = data.viewer.apps.pageInfo.hasNextPage ? data.viewer.apps.pageInfo.endCursor : null;
  } while (after && --budget > 0);

  // shortcut: беремо перші 50 просторів імен; більше в особистому акаунті не очікується.
  for (const name of namespaces) {
    let cursor: string | null = null;
    do {
      if (--budget <= 0) break;
      type N = { getNamespace: { apps: AppConn } | null };
      const data: N = await gql<N>(f, key, NAMESPACE_Q, { name, after: cursor });
      if (!data?.getNamespace) break;
      collect(data.getNamespace.apps, apps);
      cursor = data.getNamespace.apps.pageInfo.hasNextPage ? data.getNamespace.apps.pageInfo.endCursor : null;
    } while (cursor);
  }
  return { account, apps: [...apps.values()] };
}

/**
 * Записує список у базу. Зіставлення за external_id, потім за адресою.
 * Приховані сайти не повертає, зниклі позначає «Нет в Wasmer».
 * Якщо старий головний домен зник, посилання на нього переводить на новий (шлях лишається).
 */
export async function applyApps(env: Env, apps: WasmerApp[], opts: { firstImport?: boolean; hideIds?: Set<string> } = {}) {
  const db = env.DB;
  const [sitesRes, hostsRes, settings] = await Promise.all([
    db.prepare('SELECT id, external_id, host FROM sites').all<{ id: number; external_id: string | null; host: string }>(),
    db.prepare('SELECT host, site_id FROM site_hosts').all<{ host: string; site_id: number }>(),
    getSettings(db),
  ]);
  const byExt = new Map(sitesRes.results.filter((s) => s.external_id).map((s) => [s.external_id!, s.id]));
  const extById = new Map(sitesRes.results.map((s) => [s.id, s.external_id]));
  const hostById = new Map(sitesRes.results.map((s) => [s.id, s.host]));
  const hostSite = new Map(hostsRes.results.map((h) => [h.host, h.site_id]));

  const stmts: D1PreparedStatement[] = [];
  for (const app of apps) {
    const main = app.hosts[0];
    let siteId = byExt.get(app.id);
    if (siteId == null) {
      // Сайт міг з'явитися раніше через скрипт або вручну: приєднуємо його.
      siteId = app.hosts.map((h) => hostSite.get(h)).find((id) => id != null && !extById.get(id));
    }
    if (siteId != null) {
      stmts.push(
        db
          .prepare(
            `UPDATE sites SET external_id = ?2, source = 'wasmer', name = ?3, host = ?4, missing = 0,
               status = CASE WHEN status = 'pending' THEN 'approved' ELSE status END
             WHERE id = ?1`,
          )
          .bind(siteId, app.id, app.name, main),
      );
      const was = hostById.get(siteId);
      if (was && !app.hosts.includes(was)) {
        stmts.push(
          db
            .prepare(
              `UPDATE links SET target_url = ?3 || substr(target_url, length(?2) + 1)
               WHERE site_id = ?1 AND substr(target_url, 1, length(?2)) = ?2`,
            )
            .bind(siteId, `https://${was}/`, `https://${main}/`),
        );
      }
    } else {
      const hidden = opts.hideIds?.has(app.id);
      stmts.push(
        db
          .prepare(`INSERT INTO sites (host, name, source, status, external_id, is_new) VALUES (?1, ?2, 'wasmer', ?3, ?4, ?5)`)
          .bind(main, app.name, hidden ? 'hidden' : 'approved', app.id, opts.firstImport || hidden ? 0 : 1),
      );
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO site_hosts (host, site_id) SELECT j.value, s.id FROM json_each(?2) j, sites s WHERE s.external_id = ?1
           ON CONFLICT(host) DO UPDATE SET site_id = excluded.site_id`,
        )
        .bind(app.id, JSON.stringify(app.hosts)),
      db
        .prepare(
          `DELETE FROM site_hosts WHERE site_id = (SELECT id FROM sites WHERE external_id = ?1)
             AND host NOT IN (SELECT value FROM json_each(?2))`,
        )
        .bind(app.id, JSON.stringify(app.hosts)),
    );
  }
  stmts.push(
    db
      .prepare(`UPDATE sites SET missing = 1 WHERE source = 'wasmer' AND external_id NOT IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify(apps.map((a) => a.id))),
  );
  // Один пакет = один запит до D1 у межах ліміту на виклик.
  await db.batch(stmts);

  if (settings.auto_links === '1') await createAutoLinks(db);
}

/** Постійне коротке посилання для кожного сайту з Wasmer, один раз. */
async function createAutoLinks(db: D1Database) {
  const { results: sites } = await db
    .prepare(`SELECT id, name, host FROM sites WHERE source = 'wasmer' AND status = 'approved' AND auto_link_done = 0 AND missing = 0`)
    .all<{ id: number; name: string | null; host: string }>();
  if (!sites.length) return;
  const candidates = sites.map((s) => {
    const base = slugify(s.name || s.host.split('.')[0]);
    return [base, ...Array.from({ length: 3 }, () => `${base}-${randomSlug(3).toLowerCase()}`)];
  });
  const { results: taken } = await db
    .prepare('SELECT slug FROM links WHERE slug IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(candidates.flat()))
    .all<{ slug: string }>();
  const used = new Set(taken.map((t) => t.slug));
  const stmts: D1PreparedStatement[] = [];
  sites.forEach((s, i) => {
    const slug = candidates[i].find((x) => !used.has(x)) ?? randomSlug();
    used.add(slug);
    stmts.push(
      db.prepare(`INSERT OR IGNORE INTO links (slug, target_url, title, site_id) VALUES (?1, ?2, ?3, ?4)`).bind(slug, `https://${s.host}/`, s.name, s.id),
      db.prepare('UPDATE sites SET auto_link_done = 1 WHERE id = ?1').bind(s.id),
    );
  });
  await db.batch(stmts);
}

export async function saveKey(env: Env, key: string, account: string) {
  await env.DB.batch(
    setSettingsStmts(env.DB, {
      wasmer_key: await encrypt(env.ENCRYPTION_KEY, key),
      wasmer_account: account,
      wasmer_connected_at: String(now()),
      wasmer_error: '',
    }),
  );
}

/** Синхронізація за розкладом або кнопкою. Помилка Wasmer не ламає решту панелі. */
export async function syncWasmer(env: Env, f: Fetch = fetch, s?: Settings): Promise<{ ok: boolean; error?: string; count?: number }> {
  s ??= await getSettings(env.DB);
  if (!s.wasmer_key) return { ok: false, error: 'not_connected' };
  let key: string;
  try {
    key = await decrypt(env.ENCRYPTION_KEY, s.wasmer_key);
  } catch {
    await env.DB.batch(setSettingsStmts(env.DB, { wasmer_error: 'invalid' }));
    return { ok: false, error: 'invalid' };
  }
  try {
    const { account, apps } = await fetchApps(key, f);
    await applyApps(env, apps);
    await env.DB.batch(setSettingsStmts(env.DB, { wasmer_account: account, wasmer_synced_at: String(now()), wasmer_error: '' }));
    return { ok: true, count: apps.length };
  } catch (e) {
    const kind = e instanceof WasmerError ? e.kind : 'unavailable';
    if (!(e instanceof WasmerError)) console.error('wasmer sync failed', String(e));
    await env.DB.batch(setSettingsStmts(env.DB, { wasmer_error: kind }));
    return { ok: false, error: kind };
  }
}
