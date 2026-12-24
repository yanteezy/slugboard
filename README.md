# Slugboard

A small self-hosted admin panel for short links, one-time links and visit statistics. It runs as a single Cloudflare Worker with a D1 database and is designed to stay within the limits of the Workers free plan.

The user interface is in Russian. Code comments are in Ukrainian.

<!-- Screenshots: add images made with demo data here. -->

## Features

- **Short links** with a custom or random slug, an optional title, expiry date, open limit and password.
- **One-time links.** An open is counted with one atomic SQL update. Known bots, `HEAD` requests and requests marked as prefetch do not use it up.
- **Sub-links:** several short links leading to the same target, each with its own statistics.
- **Own sites in a frame.** A link to a registered site opens it in a full-page frame, so the short address stays in the address bar. Other targets get a normal redirect.
- **Visit statistics:** devices, countries, referrers, a visit log and CSV export.
- **Site script** (`/s.js`) that counts visits on your own sites. It sets no cookies and sends nothing when Global Privacy Control or Do Not Track is on.
- **Wasmer integration:** a read-only sync of your app list every 15 minutes. The API token is stored encrypted and is never returned to the browser.
- **Admin sign-in** with Cloudflare Access or a single key, with throttled login attempts.

## Tech stack

- Cloudflare Workers, D1, Static Assets and Cron Triggers
- Hono, jose
- React, Vite, TypeScript
- Vitest with the Cloudflare Workers integration

## Project structure

| Path | Contents |
|---|---|
| `src/` | Worker: redirects, public pages, sign-in, admin API, statistics script, Wasmer sync, scheduled job |
| `web/` | Admin panel (React + Vite), built into `dist/` and served by the same Worker |
| `migrations/` | D1 schema |
| `test/` | Tests |

## Getting started

Requires Node.js 22.19 or newer (22, 24 or 26+).

1. Install the dependencies:

   ```sh
   npm install
   ```

2. Create `.dev.vars` with random local secrets. The command prints nothing, and the file is ignored by Git:

   ```sh
   node -e "const r=()=>require('crypto').randomBytes(32).toString('base64url');require('fs').writeFileSync('.dev.vars',['ADMIN_KEY','VISITOR_SECRET','LINK_SECRET','ENCRYPTION_KEY'].map(k=>k+'='+r()).join('\n')+'\n')"
   ```

3. Create the local database:

   ```sh
   npm run db:local
   ```

4. Build the panel and start the Worker:

   ```sh
   npm run dev
   ```

Open `http://localhost:8787/admin` and sign in with the `ADMIN_KEY` value from `.dev.vars`.

## Configuration

Secrets go in `.dev.vars` locally (see `.dev.vars.example`) and are set with `wrangler secret put` in production.

| Secret | Purpose |
|---|---|
| `ADMIN_KEY` | Sign-in key, used when `AUTH_MODE` is `key` |
| `VISITOR_SECRET` | Daily visitor hash and login throttling |
| `LINK_SECRET` | Link passwords |
| `ENCRYPTION_KEY` | Encryption of the stored Wasmer token |

These variables are set in `wrangler.jsonc`:

| Variable | Purpose |
|---|---|
| `AUTH_MODE` | `key` or `access`. Any other value keeps the panel closed |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access team domain, for `access` mode |
| `ACCESS_AUD` | Cloudflare Access application audience tag, for `access` mode |

## Tests

```sh
npm test
npm run check
```

`npm run check` runs the TypeScript type check.

## Deployment

1. Sign in and create a database:

   ```sh
   npx wrangler login
   npx wrangler d1 create slugboard
   ```

2. Replace the placeholder `database_id` in `wrangler.jsonc` with the new ID.
3. Set each secret from the table above with `npx wrangler secret put <NAME>`.
4. Build, apply the migrations and deploy:

   ```sh
   npm run deploy
   ```

With Cloudflare Access, protect only the `/admin` path. Protecting the whole domain would block the public short links.

## Known limitations

- **Personal data.** The full IP address of each visitor is stored until the visit is cleaned up (30 days by default, configurable). Check your legal obligations, such as GDPR, before using it with real visitors.
- **One admin.** There are no user accounts or roles.
- **Link passwords** use HMAC-SHA-256 instead of a slow password hash, because the free plan allows 10 ms of CPU time per request.
- **One-time links** can be used up by a client that preloads pages without sending prefetch headers.
- **Framed sites** must allow embedding.
- **CSV export** returns at most 5,000 rows at a time.
- **Rate limiting** of the statistics endpoint is kept in memory per Worker isolate, so it is not global.
- **Wasmer sync** reads at most 50 namespaces.

## Third-party assets

The Golos Text and JetBrains Mono fonts are distributed under the SIL Open Font License 1.1. The license texts are in `web/public/assets/fonts/`.
