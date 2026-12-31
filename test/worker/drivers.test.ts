import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Driver } from '../../shared/types'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<
      unknown,
      IncomingRequestCfProperties
    >,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM dispatch_edits`),
    env.DB.prepare(`DELETE FROM order_edits`),
    env.DB.prepare(`DELETE FROM dispatch_charges`),
    env.DB.prepare(`DELETE FROM order_trips`),
    env.DB.prepare(`DELETE FROM order_customers`),
    env.DB.prepare(`DELETE FROM orders`),
    env.DB.prepare(`DELETE FROM dispatch_dead_miles`),
    env.DB.prepare(`DELETE FROM dispatches`),
    env.DB.prepare(`DELETE FROM driver_vehicle_assignments`),
    env.DB.prepare(`DELETE FROM driver_aliases`),
    env.DB.prepare(`DELETE FROM drivers`),
    env.DB.prepare(`DELETE FROM field_corrections`),
  ])
})

describe('drivers', () => {
  it('adds a driver with a tidied name, once', async () => {
    const res = await call('/drivers', 'POST', { name: '  Nathaniel \n Martin ', phone: '204-555-0123' })
    expect(res.status).toBe(201)
    const d = await json<Driver>(res)
    expect(d).toMatchObject({ name: 'Nathaniel Martin', phone: '204-555-0123', status: 'active', payPerMileMinor: null, aliases: [] })
    const dupe = await call('/drivers', 'POST', { name: 'nathaniel martin' })
    expect(dupe.status).toBe(409)
    expect((await call('/drivers', 'POST', { name: ' ' })).status).toBe(422)
  })

  it('lists active drivers first, with their approved spellings', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO drivers (id, name, status) VALUES ('a', 'Zed Old', 'inactive'), ('b', 'Amy New', 'active')`),
      env.DB.prepare(`INSERT INTO driver_aliases (alias, driver_id) VALUES ('AMY N', 'b')`),
    ])
    const list = await json<Driver[]>(await call('/drivers'))
    expect(list.map((d) => d.name)).toEqual(['Amy New', 'Zed Old'])
    expect(list[0]!.aliases).toEqual(['AMY N'])
  })

  it('edits one field at a time and logs it, without copying phone numbers into the log', async () => {
    const d = await json<Driver>(await call('/drivers', 'POST', { name: 'Ravi Patel' }))
    expect((await json<Driver>(await call(`/drivers/${d.id}`, 'PATCH', { field: 'payPerMileMinor', value: '0.55' }))).payPerMileMinor).toBe(55)
    expect((await json<Driver>(await call(`/drivers/${d.id}`, 'PATCH', { field: 'phone', value: '(204) 555-0199' }))).phone).toBe('(204) 555-0199')
    expect((await json<Driver>(await call(`/drivers/${d.id}`, 'PATCH', { field: 'status', value: 'inactive' }))).status).toBe('inactive')
    expect((await call(`/drivers/${d.id}`, 'PATCH', { field: 'payPerMileMinor', value: '55' })).status).toBe(422) // dollars, not cents
    expect((await call(`/drivers/${d.id}`, 'PATCH', { field: 'vin', value: 'x' })).status).toBe(422)
    const { results } = await env.DB.prepare(`SELECT field, old_value AS o, new_value AS n FROM field_corrections WHERE record_table = 'drivers' AND record_id = ? ORDER BY corrected_at`)
      .bind(d.id)
      .all<{ field: string; o: string | null; n: string | null }>()
    expect(results).toEqual([
      { field: 'created', o: null, n: 'Ravi Patel' },
      { field: 'payPerMileMinor', o: null, n: '0.55' },
      { field: 'phone', o: null, n: 'set' },
      { field: 'status', o: 'active', n: 'inactive' },
    ])
  })
})

describe('removing a driver', () => {
  beforeEach(async () => {
    await env.DB.batch([env.DB.prepare(`DELETE FROM trip_drivers`), env.DB.prepare(`DELETE FROM trip_numbers`), env.DB.prepare(`DELETE FROM trips WHERE id = 'tr1'`)])
  })

  it('removes a driver with no history, with their spellings, and logs it', async () => {
    const d = await json<Driver>(await call('/drivers', 'POST', { name: 'Jasii Test' }))
    await env.DB.prepare(`INSERT INTO driver_aliases (alias, driver_id) VALUES ('jasii', ?)`).bind(d.id).run()
    expect((await call(`/drivers/${d.id}`, 'DELETE')).status).toBe(200)
    expect(await env.DB.prepare(`SELECT 1 FROM drivers WHERE id = ?`).bind(d.id).first()).toBeNull()
    expect(await env.DB.prepare(`SELECT 1 FROM driver_aliases WHERE driver_id = ?`).bind(d.id).first()).toBeNull()
    const log = await env.DB.prepare(`SELECT field, old_value AS oldV FROM field_corrections WHERE record_id = ? AND field = 'deleted'`).bind(d.id).first()
    expect(log).toEqual({ field: 'deleted', oldV: 'Jasii Test' })
    expect((await call(`/drivers/${d.id}`, 'DELETE')).status).toBe(404)
  })

  it('refuses a driver on a trip sheet and says to make them inactive', async () => {
    const d = await json<Driver>(await call('/drivers', 'POST', { name: 'Ravi Patel' }))
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO trips (id, start_date, end_date, start_at, end_at) VALUES ('tr1', '2026-10-05', '2026-10-08', '2026-10-05T13:00:00Z', '2026-10-08T23:00:00Z')`),
      env.DB.prepare(`INSERT INTO trip_drivers (trip_id, position, driver_id) VALUES ('tr1', 0, ?)`).bind(d.id),
    ])
    const res = await call(`/drivers/${d.id}`, 'DELETE')
    expect(res.status).toBe(409)
    expect(await json(res)).toMatchObject({ hasHistory: true, error: expect.stringMatching(/Make them inactive instead/) })
    expect(await env.DB.prepare(`SELECT name FROM drivers WHERE id = ?`).bind(d.id).first()).toEqual({ name: 'Ravi Patel' })
  })
})
