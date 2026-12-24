import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, 'migrations')),
          // тестові значення, не справжні секрети
          AUTH_MODE: 'key',
          ADMIN_KEY: 'test-admin-key-0123456789abcdef0123456789',
          VISITOR_SECRET: 'test-visitor-secret',
          LINK_SECRET: 'test-link-secret',
          ENCRYPTION_KEY: 'test-encryption-key',
        },
      },
    })),
  ],
  test: { setupFiles: ['./test/setup.ts'], include: ['test/**/*.test.ts'] },
});
