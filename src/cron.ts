import { getSettings, retentionDays, setSettings } from './db';
import { now } from './util';
import { syncWasmer } from './wasmer';

const CHUNK = 5000;

/** Видаляє візити, старші за термін зберігання, порціями. */
export async function cleanup(env: Env, days: number, maxChunks = 20): Promise<number> {
  const cutoff = now() - days * 86400;
  let total = 0;
  for (let i = 0; i < maxChunks; i++) {
    const r = await env.DB.prepare('DELETE FROM visits WHERE id IN (SELECT id FROM visits WHERE ts < ?1 LIMIT ?2)').bind(cutoff, CHUNK).run();
    total += r.meta.changes;
    if (r.meta.changes < CHUNK) break;
  }
  await env.DB.prepare('DELETE FROM throttle WHERE reset_at < ?1').bind(now()).run();
  return total;
}

/** Кожні 15 хв: синхронізація Wasmer; раз на добу: очищення. */
export async function scheduled(env: Env) {
  const s = await getSettings(env.DB);
  const today = new Date().toISOString().slice(0, 10);
  if (s.last_cleanup_day !== today) {
    await cleanup(env, retentionDays(s));
    await setSettings(env.DB, { last_cleanup_day: today });
  }
  // Недійсний ключ: синхронізацію зупинено, доки ключ не замінять у панелі.
  if (s.wasmer_key && s.wasmer_error !== 'invalid') await syncWasmer(env, fetch, s);
}
