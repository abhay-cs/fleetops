import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, TIMEOUT_STATUS } from '~/lib/api'

describe('api timeout', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('gives up on a request that never answers, with a plain message', async () => {
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))))
    const err = await api('/api/dispatches', { method: 'POST', json: {}, timeoutMs: 20 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: TIMEOUT_STATUS, message: expect.stringMatching(/took too long/) })
  })

  it('leaves normal answers alone', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    await expect(api('/api/me', { timeoutMs: 1_000 })).resolves.toEqual({ ok: true })
  })
})
