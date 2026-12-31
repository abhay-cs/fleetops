import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import worker from '../../worker/index'
import type { ChangesResponse } from '../../worker/routes/changes'
import { pruneChanges, recordChanges } from '../../worker/lib/changes'
import { logged } from '../../worker/samsara/sync'
import { writeFindings } from '../../worker/verify/run'

async function changes(since?: number): Promise<ChangesResponse> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api/changes${since === undefined ? '' : `?since=${since}`}`) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ENVIRONMENT: 'development' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res.json()
}

beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM change_log`).run()
})

describe('change log', () => {
  it('starts a new client at the current cursor', async () => {
    await recordChanges(env.DB, ['units'])
    const first = await changes()
    expect(first.topics).toEqual([])
    expect(first.cursor).toBeGreaterThan(0)
  })

  it('returns distinct topics since the cursor, then nothing', async () => {
    const { cursor } = await changes()
    await recordChanges(env.DB, ['live', 'live', 'flags'])
    const next = await changes(cursor)
    expect(next.topics.sort()).toEqual(['flags', 'live'])
    expect(await changes(next.cursor)).toMatchObject({ cursor: next.cursor, topics: [] })
  })

  it('asks for a full refresh when the cursor was pruned away', async () => {
    await recordChanges(env.DB, ['units', 'units', 'units'])
    const { cursor } = await changes()
    await env.DB.prepare(`UPDATE change_log SET at = '2000-01-01T00:00:00.000Z'`).run()
    await pruneChanges(env.DB)
    await recordChanges(env.DB, ['live'])
    expect((await changes(1)).resync).toBe(true)
    expect((await changes(cursor)).resync).toBeUndefined()
  })

  it('a successful sync job records exactly one change for its topic', async () => {
    const { cursor } = await changes()
    await logged(env.DB, 'snapshot', {}, async () => 26)
    await logged(env.DB, 'fuel_energy', {}, async () => 0) // nothing written: no change recorded
    const r = await changes(cursor)
    expect(r.topics).toEqual(['live'])
    expect(r.cursor - cursor).toBe(1)
  })

  it('verification findings record a flags change in the same batch', async () => {
    const { cursor } = await changes()
    await writeFindings(env.DB, 'work_orders', 'wo-x', [{ field: 'odometer', rule: 'odometer_mismatch_samsara', severity: 'error', detail: 'off', evidence: {} }])
    expect((await changes(cursor)).topics).toEqual(['flags'])
  })

  it('rejects a malformed cursor', async () => {
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request('https://fleet.test/api/changes?since=abc') as Request<unknown, IncomingRequestCfProperties>, { ...env, ENVIRONMENT: 'development' }, ctx)
    expect(res.status).toBe(400)
  })
})
