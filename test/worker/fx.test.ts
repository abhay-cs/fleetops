import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { fxLatest, parseRateMicro, refreshProvisionalDispatches, syncFxRates } from '../../worker/jobs/fx'

const valet = (obs: [string, string][]) =>
  new Response(JSON.stringify({ observations: obs.map(([d, v]) => ({ d, FXUSDCAD: { v } })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })

function fakeFetch(responses: Response[]) {
  const calls: string[] = []
  const f = (async (url: string | URL | Request) => {
    calls.push(String(url))
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    return next
  }) as typeof fetch
  return { f, calls }
}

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
    env.DB.prepare(`DELETE FROM locations`),
    env.DB.prepare(`DELETE FROM customers`),
    env.DB.prepare(`DELETE FROM fx_rates`),
  ])
})

describe('Bank of Canada sync', () => {
  it('parses rates to integer micro-units without floats', () => {
    expect(parseRateMicro('1.3712')).toBe(1_371_200)
    expect(parseRateMicro('1.37125005')).toBe(1_371_250)
    expect(parseRateMicro('1')).toBe(1_000_000)
    expect(parseRateMicro('n/a')).toBeNull()
    expect(parseRateMicro('-1.2')).toBeNull()
  })

  it('backfills from 2024 on the first run, then only asks for newer days', async () => {
    const first = fakeFetch([valet([['2026-10-08', '1.3700'], ['2026-10-09', '1.3712']])])
    expect(await syncFxRates(env.DB, { fetch: first.f, today: '2026-10-12' })).toBe(2)
    expect(first.calls[0]).toContain('start_date=2024-01-01')
    const second = fakeFetch([valet([['2026-10-09', '1.3712'], ['2026-10-12', '1.3650']])])
    await syncFxRates(env.DB, { fetch: second.f, today: '2026-10-12' })
    expect(second.calls[0]).toContain('start_date=2026-10-10')
    const { results } = await env.DB.prepare(`SELECT rate_date AS d, rate_micro AS r FROM fx_rates ORDER BY rate_date`).all<{ d: string; r: number }>()
    expect(results).toEqual([
      { d: '2026-10-08', r: 1_370_000 },
      { d: '2026-10-09', r: 1_371_200 },
      { d: '2026-10-12', r: 1_365_000 },
    ])
    // Up to date: no call at all.
    const third = fakeFetch([])
    expect(await syncFxRates(env.DB, { fetch: third.f, today: '2026-10-12' })).toBe(0)
    expect(third.calls).toHaveLength(0)
  })

  it('reports the latest rate; a weekend is not provisional', async () => {
    await env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-09', 1371200)`).run()
    expect(await fxLatest(env.DB, '2026-10-11')).toMatchObject({ rateDate: '2026-10-09', rateMicro: 1_371_200, provisional: false }) // Sunday
    expect((await fxLatest(env.DB, '2026-10-13'))?.provisional).toBe(true) // Tuesday, Monday's/Tuesday's rate not in yet
  })

  it('re-converts a provisional USD dispatch once its day’s rate is published, and logs it', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-09', 1370000)`),
      env.DB.prepare(`INSERT INTO customers (id, name) VALUES ('c1', 'Polar Fresh')`),
      env.DB.prepare(`INSERT INTO locations (id, address, city, region, country, lat, lon) VALUES ('l1', 'a', 'Winnipeg', 'MB', 'CA', 49.9, -97.1), ('l2', 'b', 'Fargo', 'ND', 'US', 46.9, -96.8)`),
      env.DB.prepare(
        `INSERT INTO dispatches (id, seq, customer_id, origin_id, destination_id, unit_price_minor, quantity, amount_original_minor, currency_original,
           amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional, pickup_on, created_by, updated_by)
         VALUES ('x1', 1, 'c1', 'l1', 'l2', 100000, 1, 100000, 'USD', 137000, 1370000, '2026-10-09', 1, '2026-10-12', 't', 't')`,
      ),
    ])
    expect(await refreshProvisionalDispatches(env.DB)).toBe(0) // the 12th isn't published yet
    await env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-12', 1400000)`).run()
    expect(await refreshProvisionalDispatches(env.DB)).toBe(1)
    const row = await env.DB.prepare(`SELECT amount_cad_minor AS cad, fx_provisional AS p, fx_rate_date AS d FROM dispatches WHERE id = 'x1'`).first()
    expect(row).toEqual({ cad: 140000, p: 0, d: '2026-10-12' })
    const edit = await env.DB.prepare(`SELECT field, edited_by AS by FROM dispatch_edits WHERE dispatch_id = 'x1'`).first()
    expect(edit).toEqual({ field: 'rate', by: 'Bank of Canada rate' })
  })

  it('fails with a plain error when the Bank doesn’t answer', async () => {
    const { f } = fakeFetch([new Response('down', { status: 503 })])
    await expect(syncFxRates(env.DB, { fetch: f, today: '2026-10-12' })).rejects.toThrow(/answered 503/)
  })
})
