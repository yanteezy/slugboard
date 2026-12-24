import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { setSettings } from '../src/db';
import { saveKey, syncWasmer, WASMER_API } from '../src/wasmer';
import { admin, call } from './helpers';

// домен із «!» — неперевірений
type App = { id: string; name: string; url: string; domains?: string[] };

/** Підроблений Wasmer GraphQL: viewer з пагінацією по 1 застосунку та один простір імен. */
function fakeWasmer(state: { apps: App[]; nsApps?: App[]; status?: number; token?: string }) {
  const conn = (list: App[], after: string | null) => {
    const i = after ? Number(after) : 0;
    const page = list.slice(i, i + 1);
    return {
      pageInfo: { hasNextPage: i + 1 < list.length, endCursor: String(i + 1) },
      edges: page.map((a) => ({
        node: { id: a.id, name: a.name, url: a.url, deleted: false, domains: { edges: (a.domains ?? []).map((h) => ({ node: { hostname: h.replace('!', ''), state: h.startsWith('!') ? 'UNVERIFIED' : 'VERIFIED' } })) } },
      })),
    };
  };
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe(WASMER_API);
    if (state.status) return new Response('down', { status: state.status });
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${state.token ?? 'good-key'}`) return Response.json({ data: { viewer: null } });
    const { query, variables } = JSON.parse(String(init!.body));
    expect(query).not.toMatch(/mutation/i); // лише читання
    if (query.includes('getNamespace')) return Response.json({ data: { getNamespace: { apps: conn(state.nsApps ?? [], variables.after) } } });
    return Response.json({
      data: { viewer: { username: 'me', apps: conn(state.apps, variables.after), namespaces: { edges: [{ node: { name: 'team' } }] } } },
    });
  }) as typeof fetch;
}

const sites = async () =>
  (await env.DB.prepare("SELECT id, name, host, status, is_new, missing, external_id FROM sites WHERE source = 'wasmer' ORDER BY external_id").all()).results;
const links = async () => (await env.DB.prepare('SELECT slug, site_id, target_url FROM links WHERE site_id IS NOT NULL ORDER BY slug').all()).results;

describe('синхронізація Wasmer', () => {
  beforeEach(async () => {
    await env.DB.batch([env.DB.prepare('DELETE FROM links'), env.DB.prepare('DELETE FROM sites')]);
    await saveKey(env, 'good-key', 'me');
  });

  it('імпорт з пагінацією й просторами імен; повтор не створює дублікатів', async () => {
    const state = {
      apps: [
        { id: 'a1', name: 'Blog', url: 'https://blog-me.wasmer.app/', domains: ['blog.example.com'] },
        { id: 'a2', name: 'Shop', url: 'https://shop.wasmer.app' },
      ],
      nsApps: [{ id: 'a3', name: 'Team Site', url: 'https://team-site.wasmer.app' }, { id: 'a1', name: 'Blog', url: 'https://blog-me.wasmer.app/' }],
    };
    expect(await syncWasmer(env, fakeWasmer(state))).toEqual({ ok: true, count: 3 });
    expect(await syncWasmer(env, fakeWasmer(state))).toEqual({ ok: true, count: 3 });
    expect(await sites()).toHaveLength(3);
    const hosts = (await env.DB.prepare('SELECT host FROM site_hosts ORDER BY host').all()).results.map((r) => r.host);
    expect(hosts).toEqual(['blog-me.wasmer.app', 'blog.example.com', 'shop.wasmer.app', 'team-site.wasmer.app']);
    const l = await links();
    expect(l.map((x) => x.slug)).toEqual(['blog', 'shop', 'team-site']);
    expect(l[0].target_url).toBe('https://blog-me.wasmer.app/');
  });

  it('новий застосунок з’являється з позначкою, прихований не повертається, зниклий позначено', async () => {
    const state = { apps: [{ id: 'a1', name: 'Blog', url: 'https://blog.wasmer.app' }, { id: 'a2', name: 'Old', url: 'https://old.wasmer.app' }] };
    await syncWasmer(env, fakeWasmer(state));
    const blog = (await sites()).find((s) => s.external_id === 'a1')!;
    await admin(`/sites/${blog.id}`, 'PATCH', { status: 'hidden' });

    state.apps = [
      { id: 'a1', name: 'Blog renamed', url: 'https://blog.wasmer.app', domains: ['blog.example.com'] } as App,
      { id: 'a4', name: 'New', url: 'https://new.wasmer.app' },
    ];
    await syncWasmer(env, fakeWasmer(state));
    const s = await sites();
    expect(s).toHaveLength(3);
    expect(s.find((x) => x.external_id === 'a1')).toMatchObject({ status: 'hidden', name: 'Blog renamed' });
    expect(s.find((x) => x.external_id === 'a2')).toMatchObject({ missing: 1 });
    expect(s.find((x) => x.external_id === 'a4')).toMatchObject({ status: 'approved', is_new: 1 });
    // відредаговане посилання не змінюється
    expect((await links()).find((l) => l.slug === 'blog')).toMatchObject({ target_url: 'https://blog.wasmer.app/' });
  });

  it('неперевірений головний домен пропускається, посилання переходять на робочий', async () => {
    await syncWasmer(env, fakeWasmer({ apps: [{ id: 'a1', name: 'Pets', url: 'https://old-pets.wasmer.app' }] }));
    const site = (await sites())[0];
    await admin('/links', 'POST', { target_url: 'https://old-pets.wasmer.app/game?x=1', slug: 'pets-game' });
    await syncWasmer(env, fakeWasmer({
      apps: [{ id: 'a1', name: 'Pets', url: 'https://www.typo.app', domains: ['!www.typo.app', '!typo.app', 'pets-1.wasmer.app'] }],
    }));
    expect((await sites())[0]).toMatchObject({ id: site.id, host: 'pets-1.wasmer.app' });
    const hosts = (await env.DB.prepare('SELECT host FROM site_hosts').all()).results.map((r) => r.host);
    expect(hosts).toEqual(['pets-1.wasmer.app']);
    const l = await links();
    expect(l.find((x) => x.slug === 'pets')).toMatchObject({ target_url: 'https://pets-1.wasmer.app/' });
    expect(l.find((x) => x.slug === 'pets-game')).toMatchObject({ target_url: 'https://pets-1.wasmer.app/game?x=1' });
  });

  it('ручне посилання з тією ж назвою отримує суфікс', async () => {
    await env.DB.prepare("INSERT INTO links (slug, target_url) VALUES ('shop', 'https://x.example/')").run();
    await syncWasmer(env, fakeWasmer({ apps: [{ id: 'a2', name: 'Shop', url: 'https://shop.wasmer.app' }] }));
    expect((await links())[0].slug).toMatch(/^shop-[a-z2-9]{3}$/);
  });

  it('недійсний ключ зупиняє синхронізацію, переадресація працює', async () => {
    await env.DB.prepare("INSERT INTO links (slug, target_url) VALUES ('still', 'https://ok.example/')").run();
    expect(await syncWasmer(env, fakeWasmer({ apps: [], token: 'other' }))).toEqual({ ok: false, error: 'invalid' });
    const res = await admin('/settings');
    expect(((await res.json()) as { wasmer: { error: string } }).wasmer.error).toBe('invalid');
    expect((await call('/still', { redirect: 'manual' })).status).toBe(302);
  });

  it('збій Wasmer зберігає останній список', async () => {
    await syncWasmer(env, fakeWasmer({ apps: [{ id: 'a1', name: 'Blog', url: 'https://blog.wasmer.app' }] }));
    expect(await syncWasmer(env, fakeWasmer({ apps: [], status: 502 }))).toEqual({ ok: false, error: 'unavailable' });
    expect(await sites()).toHaveLength(1);
    expect((await call('/blog', { redirect: 'manual' })).status).toBe(200); // свій сайт — без переадресації
  });

  it('сайт, що прийшов зі скрипта, приєднується до застосунку', async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sites (id, host, source, status) VALUES (77, 'blog.wasmer.app', 'script', 'pending')"),
      env.DB.prepare("INSERT INTO site_hosts (host, site_id) VALUES ('blog.wasmer.app', 77)"),
    ]);
    await syncWasmer(env, fakeWasmer({ apps: [{ id: 'a1', name: 'Blog', url: 'https://blog.wasmer.app' }] }));
    const s = await sites();
    expect(s).toEqual([expect.objectContaining({ id: 77, status: 'approved', external_id: 'a1' })]);
  });

  it('вимкнення автопосилань у налаштуваннях', async () => {
    await setSettings(env.DB, { auto_links: '0' });
    await syncWasmer(env, fakeWasmer({ apps: [{ id: 'a1', name: 'Blog', url: 'https://blog.wasmer.app' }] }));
    expect(await links()).toHaveLength(0);
    await setSettings(env.DB, { auto_links: '1' });
  });

  it('ключ у базі зашифрований і відсутній у відповідях API', async () => {
    await saveKey(env, 'super-secret-wasmer-key', 'me');
    const raw = (await env.DB.prepare("SELECT value FROM settings WHERE key = 'wasmer_key'").first<{ value: string }>())!.value;
    expect(raw).toMatch(/^v1:/);
    expect(raw).not.toContain('super-secret');
    for (const p of ['/settings', '/sites', '/me', '/overview']) {
      expect(await (await admin(p)).text()).not.toContain('super-secret');
    }
    await admin('/wasmer', 'DELETE');
    const after = await env.DB.prepare("SELECT value FROM settings WHERE key = 'wasmer_key'").first<{ value: string }>();
    expect(after!.value).toBe('');
  });
});

describe('власні назви сайтів', () => {
  it('назва з панелі зберігається після синхронізації, порожня повертає назву з Wasmer', async () => {
    await env.DB.batch([env.DB.prepare('DELETE FROM links'), env.DB.prepare('DELETE FROM sites')]);
    await saveKey(env, 'good-key', 'me');
    const state = { apps: [{ id: 'a1', name: 'Blog', url: 'https://blog.wasmer.app' }] };
    await syncWasmer(env, fakeWasmer(state));
    const id = (await sites())[0].id;
    expect((await admin(`/sites/${id}`, 'PATCH', { label: 'Мой блог' })).status).toBe(200);
    state.apps[0].name = 'Blog v2';
    await syncWasmer(env, fakeWasmer(state));
    const row = await env.DB.prepare('SELECT name, label FROM sites WHERE id = ?').bind(id).first();
    expect(row).toEqual({ name: 'Blog v2', label: 'Мой блог' });
    await admin(`/sites/${id}`, 'PATCH', { label: '' });
    expect((await env.DB.prepare('SELECT label FROM sites WHERE id = ?').bind(id).first())!.label).toBeNull();
  });
});
