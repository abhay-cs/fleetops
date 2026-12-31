import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'

const alias = {
  '@': fileURLToPath(new URL('.', import.meta.url)),
  '~': fileURLToPath(new URL('./src', import.meta.url)),
  '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)))
  return {
    test: {
      projects: [
        {
          // Worker code runs inside workerd with real D1 bindings (isolated per test file).
          plugins: [
            cloudflareTest({
              wrangler: { configPath: './wrangler.jsonc' },
              miniflare: { bindings: { TEST_MIGRATIONS: migrations, ENVIRONMENT: 'test' } },
            }),
          ],
          resolve: { alias },
          test: {
            name: 'worker',
            include: ['test/worker/**/*.test.ts'],
            setupFiles: ['./test/worker/apply-migrations.ts'],
          },
        },
        {
          plugins: [react()],
          resolve: { alias },
          test: {
            name: 'ui',
            environment: 'happy-dom',
            include: ['test/ui/**/*.test.{ts,tsx}', 'shared/**/*.test.ts'],
          },
        },
      ],
    },
  }
})
