import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import worker from '../../worker/index'
import { uuidv7 } from '../../worker/lib/ids'

async function call(path: string, overrides: Partial<Env> = {}, headers: HeadersInit = {}, method = 'GET') {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test${path}`, { headers, method }) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ...overrides },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

describe('auth', () => {
  it('rejects requests without an Access JWT outside development', async () => {
    const res = await call('/api/me', { ENVIRONMENT: 'production', ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', ACCESS_AUD: 'aud' })
    expect(res.status).toBe(401)
  })

  it('rejects a malformed JWT', async () => {
    const res = await call(
      '/api/me',
      { ENVIRONMENT: 'production', ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', ACCESS_AUD: 'aud' },
      { 'Cf-Access-Jwt-Assertion': 'not.a.jwt' },
    )
    expect(res.status).toBe(401)
  })

  it('fails closed when Access is not configured', async () => {
    const res = await call('/api/me', { ENVIRONMENT: 'production', ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' })
    expect(res.status).toBe(401)
  })

  it('uses the dev user in development', async () => {
    const res = await call('/api/me', { ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' })
    expect(await res.json()).toEqual({ email: 'ops@example.com' })
  })
})

describe('public demo', () => {
  it('lets anyone read', async () => {
    const res = await call('/api/me', { ENVIRONMENT: 'demo' })
    expect(await res.json()).toEqual({ email: 'visitor@example.com', demo: true })
    expect((await call('/api/units', { ENVIRONMENT: 'demo' })).status).toBe(200)
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses %s on every path, the Telegram webhook included', async (method) => {
    for (const path of ['/api/units/x', '/api/documents', '/api/places/towns', '/api/telegram/webhook'])
      expect((await call(path, { ENVIRONMENT: 'demo' }, {}, method)).status).toBe(403)
  })
})

describe('health', () => {
  it('reports the database as reachable', async () => {
    const res = await call('/api/health', { ENVIRONMENT: 'development' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, db: 'ok' })
  })
})

describe('uuidv7', () => {
  it('is RFC-shaped and sorts by time', () => {
    const a = uuidv7(1_700_000_000_000)
    const b = uuidv7(1_700_000_000_001)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(a < b).toBe(true)
  })
})
