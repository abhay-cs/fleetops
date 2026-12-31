import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoadFailed, isFailed, isWaiting } from '~/components/ops/Loading'
import { ApiError, api, shouldRetry } from '~/lib/api'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('api() failures', () => {
  it('throws a 404 straight away, sent once', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ error: 'not_found' }, 404))
    vi.stubGlobal('fetch', fetchMock)
    await expect(api('/api/units/x')).rejects.toMatchObject({ status: 404, message: 'not_found' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('never re-sends a failed write (it must not run twice)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ error: 'bad amount' }, 422))
    vi.stubGlobal('fetch', fetchMock)
    await expect(api('/api/work-orders/1', { method: 'PATCH', json: { amount: 'x' } })).rejects.toBeInstanceOf(ApiError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('shouldRetry', () => {
  it('retries network errors and 5xx up to 3 times', () => {
    expect(shouldRetry(0, new TypeError('Failed to fetch'))).toBe(true)
    expect(shouldRetry(2, new ApiError('internal_error', 500))).toBe(true)
    expect(shouldRetry(3, new ApiError('internal_error', 500))).toBe(false)
  })
  it('treats client errors as final', () => {
    for (const status of [400, 401, 403, 404, 409, 422]) expect(shouldRetry(0, new ApiError('x', status))).toBe(false)
  })
})

const q = (over: Partial<Parameters<typeof isWaiting>[0]>) => ({ data: undefined, isPending: false, isFetching: false, isError: false, error: null, failureCount: 0, refetch: vi.fn(), ...over })

describe('query phases', () => {
  it('waits through the first load and through retries', () => {
    expect(isWaiting(q({ isPending: true, isFetching: true }))).toBe(true)
    expect(isWaiting(q({ isPending: true, isFetching: true, failureCount: 2 }))).toBe(true)
  })
  it('a manual retry after failure goes back to waiting', () => {
    const retrying = q({ isError: true, isFetching: true, error: new ApiError('x', 500) })
    expect(isWaiting(retrying)).toBe(true)
    expect(isFailed(retrying)).toBe(false)
  })
  it('fails only when retries are done and nothing is cached', () => {
    expect(isFailed(q({ isError: true, error: new ApiError('x', 500) }))).toBe(true)
    expect(isFailed(q({ isError: true, error: new ApiError('x', 500), data: [] as never }))).toBe(false)
  })
})

describe('LoadFailed', () => {
  it('explains a missing record and retries on click', () => {
    const query = q({ isError: true, error: new ApiError('not_found', 404) })
    render(<LoadFailed query={query} what="unit" record />)
    expect(screen.getByText('Not found')).toBeTruthy()
    expect(screen.getByText(/This unit may have been removed/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(query.refetch).toHaveBeenCalled()
  })
  it('a missing list endpoint is "not available", not "removed"', () => {
    render(<LoadFailed query={q({ isError: true, error: new ApiError('not_found', 404) })} what="attention list" />)
    expect(screen.getByText("Attention list isn't available")).toBeTruthy()
  })
  it('offers sign-in when the session expired', () => {
    render(<LoadFailed query={q({ isError: true, error: new ApiError('unauthorized', 401) })} />)
    expect(screen.getByText('Your session expired')).toBeTruthy()
    expect(screen.getByRole('button', { name: /sign in again/i })).toBeTruthy()
  })
  it('passes server hints through (e.g. Samsara not configured)', () => {
    render(<LoadFailed query={q({ isError: true, error: new ApiError('Samsara rejected the token.', 502) })} what="telematics" />)
    expect(screen.getByText("Telematics isn't available")).toBeTruthy()
    expect(screen.getByText('Samsara rejected the token.')).toBeTruthy()
  })
})
