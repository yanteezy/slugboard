import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { admin, call, ORIGIN } from './helpers';

describe('вхід в адмінку', () => {
  it('без входу API повертає 401, сторінки ведуть на вхід', async () => {
    expect((await call('/admin/api/links')).status).toBe(401);
    expect((await call('/admin/api/settings', { method: 'PUT', headers: { origin: ORIGIN }, body: '{}' })).status).toBe(401);
    const page = await call('/admin/links', { redirect: 'manual' });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe('/admin/login');
  });

  it('підроблена cookie не підходить', async () => {
    const fake = `slugboard_session=v1.${Math.floor(Date.now() / 1000) + 999}.${'0'.repeat(64)}`;
    expect((await call('/admin/api/links', { headers: { cookie: fake } })).status).toBe(401);
  });

  it('вхід ключем: неправильний — 401, правильний — cookie з потрібними прапорцями', async () => {
    const form = (key: string) =>
      call('/admin/login', { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: 'key=' + encodeURIComponent(key) });
    expect((await form('wrong')).status).toBe(401);
    const ok = await form(env.ADMIN_KEY);
    expect(ok.status).toBe(303);
    const c = ok.headers.get('set-cookie')!;
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=604800']) expect(c).toContain(flag);
    expect((await call('/admin/api/links', { headers: { cookie: c.split(';')[0] } })).status).toBe(200);
  });

  it('Cloudflare Access: без JWT і з підробленим JWT — 401', async () => {
    const accessEnv = { AUTH_MODE: 'access', ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', ACCESS_AUD: 'aud123' };
    expect((await call('/admin/api/links', { env: accessEnv })).status).toBe(401);
    const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ aud: 'aud123', iss: accessEnv.ACCESS_TEAM_DOMAIN, exp: 9999999999 })}.`;
    expect((await call('/admin/api/links', { env: accessEnv, headers: { 'cf-access-jwt-assertion': forged } })).status).toBe(401);
    expect((await call('/admin/api/links', { env: accessEnv, headers: { 'cf-access-jwt-assertion': 'garbage' } })).status).toBe(401);
  });

  it('якщо вхід не налаштовано, адмінка закрита', async () => {
    expect((await call('/admin/api/links', { env: { AUTH_MODE: '' } })).status).toBe(503);
    expect((await call('/admin/api/links', { env: { AUTH_MODE: 'key', ADMIN_KEY: 'short' } })).status).toBe(503);
    expect((await call('/admin/', { env: { AUTH_MODE: 'access', ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' } })).status).toBe(503);
  });

  it('зміна даних без правильного Origin відхиляється', async () => {
    const ok = await admin('/links', 'POST', { target_url: 'example.com' });
    expect(ok.status).toBe(201);
    const cookie = (await import('../src/auth')).sessionCookie(env.ADMIN_KEY).then((c) => c.split(';')[0]);
    const res = await call('/admin/api/links', { method: 'POST', headers: { cookie: await cookie, origin: 'https://evil.example' }, body: '{"target_url":"example.com"}' });
    expect(res.status).toBe(403);
  });
});

describe('API адмінки', () => {
  it('архів і повернення', async () => {
    const { link } = (await (await admin('/links', 'POST', { target_url: 'example.org' })).json()) as { link: { id: number; slug: string } };
    await admin(`/links/${link.id}`, 'PATCH', { archived: true });
    expect((await call('/' + link.slug)).status).toBe(404);
    await admin(`/links/${link.id}`, 'PATCH', { archived: false });
    expect((await call('/' + link.slug, { redirect: 'manual' })).status).toBe(302);
  });

  it('CSV екранує формули', async () => {
    await env.DB.prepare("INSERT INTO sites (id, host, source, status) VALUES (900, 'csv.example', 'manual', 'approved')").run();
    await env.DB.prepare("INSERT INTO visits (site_id, path, visitor_hash, referrer_host) VALUES (900, '/a', 'h', '=cmd|calc')").run();
    const csv = await (await admin('/visits.csv?site_id=900')).text();
    expect(csv).toContain("'=cmd|calc");
    expect(csv).not.toMatch(/,=cmd/);
  });

  it('заголовки безпеки', async () => {
    const res = await call('/privacy');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
});

describe('обзор', () => {
  it('графік рахує сьогоднішні переходи з урахуванням часового поясу', async () => {
    const { link } = (await (await admin('/links', 'POST', { target_url: 'chart.example' })).json()) as { link: { slug: string } };
    await call('/' + link.slug, { redirect: 'manual' });
    await call('/' + link.slug, { redirect: 'manual' });
    for (const tz of [0, 120, -300]) {
      const o = (await (await admin(`/overview?tz=${tz}`)).json()) as { chart: { visits: number }[]; visits: number; uniques: number };
      expect(o.chart).toHaveLength(14);
      expect(o.chart.reduce((a, d) => a + d.visits, 0)).toBe(o.visits);
      expect(o.chart.at(-1)!.visits).toBeGreaterThanOrEqual(2);
      expect(o.uniques).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('форми в браузері', () => {
  it('сторінки з формами не змушують браузер слати Origin: null', async () => {
    for (const p of ['/admin/login', '/privacy']) {
      const res = await call(p);
      expect(res.headers.get('referrer-policy')).toBe('same-origin');
      expect(await res.text()).not.toContain('no-referrer');
    }
    // сама переадресація як і раніше не передає адресу сторінки
    await env.DB.prepare("INSERT INTO links (slug, target_url) VALUES ('refpol', 'https://example.com/')").run();
    expect((await call('/refpol', { redirect: 'manual' })).headers.get('referrer-policy')).toBe('no-referrer');
  });
});
