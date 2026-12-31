import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { FleetTelematics, FuelTargetSetting } from '../../shared/types'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare(`DELETE FROM app_settings`), env.DB.prepare(`DELETE FROM field_corrections WHERE record_table = 'app_settings'`)])
})

describe('fleet fuel target', () => {
  it('starts at 3 km/L with the slider range', async () => {
    expect(await json<FuelTargetSetting>(await call('/settings/fuel-target'))).toEqual({ kmPerL: 3, default: 3, min: 1.5, max: 5, step: 0.1 })
  })

  it('saves a new target to one decimal, logs who moved it, and the fuel screens use it', async () => {
    const res = await call('/settings/fuel-target', 'PUT', { kmPerL: 2.84 })
    expect(res.status).toBe(200)
    expect((await json<FuelTargetSetting>(res)).kmPerL).toBe(2.8)
    expect((await json<FuelTargetSetting>(await call('/settings/fuel-target'))).kmPerL).toBe(2.8)
    const log = await env.DB.prepare(`SELECT old_value AS o, new_value AS n, corrected_by AS who FROM field_corrections WHERE record_table = 'app_settings'`).first()
    expect(log).toEqual({ o: '3', n: '2.8', who: 'ops@example.com' })
    const fleet = await json<FleetTelematics>(await call('/fleet/telematics?from=2026-10-01&to=2026-10-31'))
    expect(fleet.targetKmPerLitre).toBe(2.8)
  })

  it('refuses a target outside the range', async () => {
    expect((await call('/settings/fuel-target', 'PUT', { kmPerL: 0.5 })).status).toBe(422)
    expect((await call('/settings/fuel-target', 'PUT', { kmPerL: 9 })).status).toBe(422)
    expect((await call('/settings/fuel-target', 'PUT', { kmPerL: 'three' })).status).toBe(422)
  })
})
