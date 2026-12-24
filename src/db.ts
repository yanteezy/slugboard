import { cleanPath, hmacHex, isBot, now, parseUa, refHost } from './util';

export const DEFAULT_PRIVACY =
  'Сервис «Slugboard» записывает время перехода, тип устройства, страну, город и IP-адрес. ' +
  'Cookie и отпечатки браузера не используются. Если в браузере включены «Не отслеживать» или Global Privacy Control, ' +
  'посещения сайтов не учитываются. Записи автоматически удаляются через {days} дн.';

export const DEFAULTS = {
  retention_days: '30',
  auto_links: '1',
  onboarding_done: '0',
  wasmer_key: '',
  wasmer_account: '',
  wasmer_connected_at: '',
  wasmer_synced_at: '',
  wasmer_error: '',
  last_cleanup_day: '',
};
export type Settings = typeof DEFAULTS;

export async function getSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s = { ...DEFAULTS };
  for (const r of results) if (r.key in s) s[r.key as keyof Settings] = r.value;
  return s;
}

export function setSettingsStmts(db: D1Database, values: Partial<Settings>) {
  return Object.entries(values).map(([k, v]) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(v)),
  );
}

export async function setSettings(db: D1Database, values: Partial<Settings>) {
  const stmts = setSettingsStmts(db, values);
  if (stmts.length) await db.batch(stmts);
}

export const retentionDays = (s: Settings) => Math.min(365, Math.max(1, parseInt(s.retention_days, 10) || 30));

export function privacyText(s: Settings) {
  return DEFAULT_PRIVACY.replaceAll('{days}', String(retentionDays(s)));
}

/** true — дозволено. Лічильник у вікні windowSec. */
export async function throttle(db: D1Database, key: string, limit: number, windowSec: number): Promise<boolean> {
  const t = now();
  const row = await db
    .prepare(
      `INSERT INTO throttle (key, n, reset_at) VALUES (?1, 1, ?2 + ?3)
       ON CONFLICT(key) DO UPDATE SET
         n = CASE WHEN reset_at <= ?2 THEN 1 ELSE n + 1 END,
         reset_at = CASE WHEN reset_at <= ?2 THEN ?2 + ?3 ELSE reset_at END
       RETURNING n`,
    )
    .bind(key, t, windowSec)
    .first<{ n: number }>();
  return (row?.n ?? 1) <= limit;
}

/** Хеш IP для ключів обмеження: сам IP у базу не потрапляє. */
export const ipKey = (secret: string, req: Request) => hmacHex(secret, 'ip|' + (req.headers.get('cf-connecting-ip') ?? '')).then((h) => h.slice(0, 24));

export type VisitTarget = { linkId: number; siteId?: number | null } | { siteId: number; path?: unknown; referrer?: unknown };

/** Записує візит. Ботів і прев'ю пропускає. Викликати через ctx.waitUntil. */
export async function recordVisit(env: Env, req: Request, target: VisitTarget): Promise<void> {
  const ua = req.headers.get('user-agent') ?? '';
  if (isBot(ua)) return;
  const ip = req.headers.get('cf-connecting-ip') ?? '';
  const day = new Date().toISOString().slice(0, 10);
  const visitor = (await hmacHex(env.VISITOR_SECRET, `${day}|${ip}|${ua}`)).slice(0, 32);
  const cf = (req as { cf?: IncomingRequestCfProperties }).cf;
  const { device, os, browser } = parseUa(ua);
  const isLink = 'linkId' in target;
  await env.DB.prepare(
    `INSERT INTO visits (link_id, site_id, path, visitor_hash, ip, country, city, device, os, browser, referrer_host)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
  )
    .bind(
      isLink ? target.linkId : null,
      target.siteId ?? null,
      isLink ? null : cleanPath(target.path),
      visitor,
      ip.slice(0, 45) || null,
      (cf?.country as string | undefined) ?? null,
      (cf?.city as string | undefined) ?? null,
      device,
      os,
      browser,
      isLink ? refHost(req.headers.get('referer')) : refHost(target.referrer),
    )
    .run();
}
