import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { cleanup } from '../src/cron';
import { call } from './helpers';

const beacon = (origin: string, body: object = { p: '/page?utm=1#x', r: 'https://google.com/search?q=1' }, headers: Record<string, string> = {}) =>
  call('/c', { method: 'POST', headers: { origin, 'content-type': 'text/plain', ...headers }, body: JSON.stringify(body) });

const count = async (sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())!.n;

describe('скрипт статистики', () => {
  it('s.js менше 2 КБ', async () => {
    const js = await (await call('/s.js')).text();
    expect(new TextEncoder().encode(js).length).toBeLessThan(2048);
    expect(js).toContain('https://slugboard.test/c');
    expect(js).toContain('globalPrivacyControl');
  });

  it('невідомий домен стає pending, його візити не записуються', async () => {
    expect((await beacon('https://unknown.example')).status).toBe(204);
    const site = await env.DB.prepare("SELECT id, status, source FROM sites WHERE host = 'unknown.example'").first<{ id: number; status: string; source: string }>();
    expect(site).toMatchObject({ status: 'pending', source: 'script' });
    await beacon('https://unknown.example');
    expect(await count("SELECT COUNT(*) AS n FROM sites WHERE host = 'unknown.example'")).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM visits WHERE site_id = ?', site!.id)).toBe(0);
  });

  it('підтверджений домен: шлях без параметрів, лише домен джерела', async () => {
    await env.DB.prepare("INSERT INTO sites (id, host, source, status) VALUES (500, 'mine.example', 'manual', 'approved')").run();
    await env.DB.prepare("INSERT INTO site_hosts (host, site_id) VALUES ('mine.example', 500)").run();
    await beacon('https://mine.example');
    const v = await env.DB.prepare('SELECT path, referrer_host FROM visits WHERE site_id = 500').first();
    expect(v).toEqual({ path: '/page', referrer_host: 'google.com' });
    await beacon('https://mine.example', {}, { 'sec-gpc': '1' });
    await beacon('https://mine.example', {}, { 'user-agent': 'Googlebot/2.1' });
    expect(await count('SELECT COUNT(*) AS n FROM visits WHERE site_id = 500')).toBe(1);
  });

  it('обмежує розмір тіла', async () => {
    const res = await call('/c', { method: 'POST', headers: { origin: 'https://mine.example' }, body: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
  });
});

describe('очищення', () => {
  it('видаляє лише старі візити', async () => {
    await env.DB.prepare("INSERT INTO sites (id, host, source, status) VALUES (600, 'old.example', 'manual', 'approved')").run();
    const t = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO visits (site_id, ts, visitor_hash) VALUES (600, ?, 'old')").bind(t - 31 * 86400),
      env.DB.prepare("INSERT INTO visits (site_id, ts, visitor_hash) VALUES (600, ?, 'new')").bind(t - 29 * 86400),
    ]);
    expect(await cleanup(env, 30)).toBe(1);
    const { results } = await env.DB.prepare('SELECT visitor_hash FROM visits WHERE site_id = 600').all();
    expect(results).toEqual([{ visitor_hash: 'new' }]);
  });
});

describe('стерти відвідувачів', () => {
  it('видаляє всі візити, посилання й сайти лишаються', async () => {
    const { admin } = await import('./helpers');
    await env.DB.prepare("INSERT INTO sites (id, host, source, status) VALUES (700, 'wipe.example', 'manual', 'approved')").run();
    await env.DB.prepare("INSERT INTO visits (site_id, visitor_hash) VALUES (700, 'a'), (700, 'b')").run();
    const r = (await (await admin('/visits', 'DELETE')).json()) as { deleted: number; done: boolean };
    expect(r.done).toBe(true);
    expect(await count('SELECT COUNT(*) AS n FROM visits')).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM sites WHERE id = 700')).toBe(1);
  });
});
