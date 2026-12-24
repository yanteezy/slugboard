import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { hashLinkPassword, now } from '../src/util';
import { admin, call, insertLink, opensOf, ORIGIN, visitsOf } from './helpers';

const post = (slug: string, body = '', headers: Record<string, string> = {}) =>
  call(`/${slug}/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, ...headers },
    body,
  });

describe('переадресація', () => {
  it('звичайне посилання: 302, no-store, no-referrer, візит записано', async () => {
    const id = await insertLink('plain1');
    const res = await call('/plain1', { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/secret/path?x=1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await visitsOf(id)).toBe(1);
  });

  it('HEAD і бот не записують візит', async () => {
    const id = await insertLink('plain2');
    expect((await call('/plain2', { method: 'HEAD' })).status).toBe(302);
    expect((await call('/plain2', { headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } })).status).toBe(302);
    expect(await visitsOf(id)).toBe(0);
  });

  it('невідома адреса й службові слова дають 404', async () => {
    expect((await call('/nope404')).status).toBe(404);
    expect((await call('/privacy')).status).toBe(200);
    expect((await call('/robots.txt')).headers.get('content-type')).toContain('text/plain');
  });
});

describe('одноразові посилання', () => {
  it('20 одночасних POST дають рівно одну переадресацію', async () => {
    await insertLink('once20', { max_opens: 1, confirm: 1 });
    const res = await Promise.all(Array.from({ length: 20 }, () => post('once20')));
    expect(res.filter((r) => r.status === 302)).toHaveLength(1);
    expect(res.filter((r) => r.status === 410)).toHaveLength(19);
    expect(await opensOf('once20')).toBe(1);
  });

  it('людина відкриває одразу без проміжної сторінки; боти, HEAD і prefetch спробу не витрачають', async () => {
    await insertLink('once-get', { max_opens: 1, confirm: 1 });
    const bot = await call('/once-get', { headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } });
    expect(bot.status).toBe(200);
    expect(await bot.text()).not.toContain('example.com');
    expect((await call('/once-get', { method: 'HEAD', headers: { 'user-agent': 'Mozilla/5.0 Chrome/140' } })).status).toBe(200);
    expect((await call('/once-get', { headers: { 'user-agent': 'Mozilla/5.0 Chrome/140', 'sec-purpose': 'prefetch' } })).status).toBe(200);
    expect(await opensOf('once-get')).toBe(0);
    const open = await call('/once-get', { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 Chrome/140' } });
    expect(open.status).toBe(302);
    expect(open.headers.get('location')).toBe('https://example.com/secret/path?x=1');
    expect(await opensOf('once-get')).toBe(1);
    expect((await call('/once-get', { headers: { 'user-agent': 'Mozilla/5.0 Chrome/140' } })).status).toBe(410);
  });

  it('прострочене, використане й архівне', async () => {
    await insertLink('exp1', { expires_at: now() - 10 });
    await insertLink('used1', { max_opens: 2, opens: 2, confirm: 1 });
    await insertLink('arch1', { archived_at: now() });
    expect((await call('/exp1')).status).toBe(410);
    expect(await (await call('/exp1')).text()).toContain('Срок действия истёк');
    expect((await post('exp1')).status).toBe(410);
    expect(await (await call('/used1')).text()).toContain('уже использована');
    expect((await post('used1')).status).toBe(410);
    expect(await opensOf('used1')).toBe(2);
    expect((await call('/arch1')).status).toBe(404);
    expect((await post('arch1')).status).toBe(404);
  });

  it('пароль перевіряється до списання спроби', async () => {
    const salt = 'abc123';
    await insertLink('pw1', { max_opens: 1, confirm: 1, password_salt: salt, password_hash: await hashLinkPassword(env.LINK_SECRET, salt, 'тайна') });
    const wrong = await post('pw1', 'password=wrong');
    expect(wrong.status).toBe(403);
    expect(await wrong.text()).toContain('Неверный пароль');
    expect(await opensOf('pw1')).toBe(0);
    const ok = await post('pw1', 'password=' + encodeURIComponent('тайна'));
    expect(ok.status).toBe(302);
    expect(await opensOf('pw1')).toBe(1);
  });

  it('чужий Origin не може витратити спробу', async () => {
    await insertLink('csrf1', { max_opens: 1, confirm: 1 });
    expect((await post('csrf1', '', { origin: 'https://evil.example' })).status).toBe(403);
    expect(await opensOf('csrf1')).toBe(0);
  });
});

describe('дані відвідувачів', () => {
  it('у базі зберігається повний IP для IPv4 та IPv6', async () => {
    const id = await insertLink('ip1');
    await call('/ip1', { headers: { 'cf-connecting-ip': '203.0.113.45' } });
    await call('/ip1', { headers: { 'cf-connecting-ip': '2001:db8:1234:5678::1' } });
    const { results } = await env.DB.prepare('SELECT * FROM visits WHERE link_id = ?').bind(id).all();
    expect(results.map((r) => r.ip).sort()).toEqual(['2001:db8:1234:5678::1', '203.0.113.45']);
  });
});

describe('створення посилань', () => {
  it('створюється лише з поля «Куда ведёт», без протоколу', async () => {
    const res = await admin('/links', 'POST', { target_url: 'example.com' });
    expect(res.status).toBe(201);
    const { link } = (await res.json()) as { link: { slug: string; target_url: string; short_url: string } };
    expect(link.target_url).toBe('https://example.com/');
    expect(link.slug).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{8}$/);
    expect(link.short_url).toBe(`${ORIGIN}/${link.slug}`);
  });

  it('заборонено javascript:, data:, власний домен і службові слова', async () => {
    for (const target_url of ['javascript:alert(1)', 'data:text/html,hi', 'https://slugboard.test/x', 'ftp://example.com']) {
      expect((await admin('/links', 'POST', { target_url })).status).toBe(400);
    }
    for (const slug of ['admin', 'privacy', 'S.JS', 'assets', 'c']) {
      expect((await admin('/links', 'POST', { target_url: 'example.com', slug })).status).toBe(400);
    }
  });

  it('ліміт відкриттів зберігається з confirm=1 (обмеження бази)', async () => {
    const res = await admin('/links', 'POST', { target_url: 'example.com', max_opens: 1, expires_in: 86400 });
    const { link } = (await res.json()) as { link: { confirm: number; slug: string } };
    expect(link.confirm).toBe(1);
  });
});

describe('свої сайти без переадресації', () => {
  it('посилання на свій сайт відкривається в рамці, кожне відкриття рахується', async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sites (id, host, name, source, status) VALUES (800, 'own.wasmer.app', 'Мой сайт', 'wasmer', 'approved')"),
      env.DB.prepare("INSERT INTO site_hosts (host, site_id) VALUES ('own.wasmer.app', 800)"),
    ]);
    const id = await insertLink('own1', { target_url: 'https://own.wasmer.app/page' });
    for (let i = 0; i < 3; i++) {
      const res = await call('/own1', { redirect: 'manual' });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('content-security-policy')).toContain('frame-src https://own.wasmer.app');
      expect(await res.text()).toContain('<iframe src="https://own.wasmer.app/page"');
    }
    expect(await visitsOf(id)).toBe(3);
    const site = await env.DB.prepare('SELECT COUNT(*) AS n FROM visits WHERE site_id = 800').first<{ n: number }>();
    expect(site?.n).toBe(3); // переходи за посиланням рахуються і в статистиці сайту
    // чужий сайт — як і раніше переадресація
    expect((await call('/plain1', { redirect: 'manual' })).status).toBe(302);
  });
});

describe('саб-посилання', () => {
  it('ведуть туди ж, що й основне, рахуються окремо й ідуть за зміною адреси', async () => {
    const main = (await (await admin('/links', 'POST', { target_url: 'example.com/a' })).json()) as { link: { id: number } };
    const sub = (await (await admin('/links', 'POST', { parent_id: main.link.id, target_url: 'evil.example', slug: 'sub-a' })).json()) as {
      link: { id: number; parent_id: number; target_url: string };
    };
    expect(sub.link.parent_id).toBe(main.link.id);
    expect(sub.link.target_url).toBe('https://example.com/a');
    // саб-посилання від саб-посилання прив'язується до основного
    const sub2 = (await (await admin('/links', 'POST', { parent_id: sub.link.id })).json()) as { link: { parent_id: number } };
    expect(sub2.link.parent_id).toBe(main.link.id);

    await call('/sub-a', { headers: { 'user-agent': 'Mozilla/5.0 Chrome/140' } });
    expect(await visitsOf(sub.link.id)).toBe(1);
    expect(await visitsOf(main.link.id)).toBe(0);

    await admin(`/links/${main.link.id}`, 'PATCH', { target_url: 'example.com/b' });
    const res = await call('/sub-a', { redirect: 'manual' });
    expect(res.headers.get('location')).toBe('https://example.com/b');
    expect((await admin('/links', 'POST', { parent_id: 999999 })).status).toBe(404);
  });
});

describe('посилання й сайти', () => {
  it('посилання на свій домен отримує сайт і його назву, фільтр за сайтом і пошук разом', async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sites (id, host, name, label, source, status) VALUES (810, 'mine.wasmer.app', 'mine', 'Мой магазин', 'wasmer', 'approved')"),
      env.DB.prepare("INSERT INTO site_hosts (host, site_id) VALUES ('mine.wasmer.app', 810)"),
    ]);
    const r = (await (await admin('/links', 'POST', { target_url: 'mine.wasmer.app/x', slug: 'mine-a' })).json()) as { link: { site_id: number; site_name: string } };
    expect(r.link.site_id).toBe(810);
    expect(r.link.site_name).toBe('Мой магазин');
    const list = (await (await admin('/links?site_id=810&q=mine-a')).json()) as { links: { slug: string }[] };
    expect(list.links.map((l) => l.slug)).toEqual(['mine-a']);
  });
});
