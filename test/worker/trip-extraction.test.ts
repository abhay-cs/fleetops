// The trip-envelope reader end to end on D1/R2 with a faked OpenRouter: two photos in, a draft trip, its flags and its
// provenance out. Synthetic data only (no client names, numbers or photos).
import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Customer, Dispatch, DocumentDetail, Location } from '../../shared/types'
import { callModel, ExtractionError } from '../../worker/extraction/openrouter'
import { enqueueExtraction, extractDocument, runExtractionBatch } from '../../worker/extraction/run'
import { DEFAULT_TRIP_MODEL } from '../../worker/extraction/tripSheet'
import worker from '../../worker/index'
import { notifyExtraction } from '../../worker/telegram/notify'
import { loadTripRows, newTripId, tripLinkStmts, tripSaveStmts } from '../../worker/trips/repo'
import type { TripRow } from '../../shared/tripModel'

const cell = (value: string | null, confidence = 0.9) => ({ value, confidence })

/** A made-up envelope: two fills (one in US gallons), a reefer fill, three stops (a ditto line and an unapproved trailer spelling), a USD expense. */
const envelope = (tripNumbers: string[] = ['1644']) => ({
  tripNumbers,
  tripNumbersConfidence: 0.92,
  primaryDriver: cell('Ravi Patel', 0.9),
  secondaryDriver: cell(null, 0),
  truck: cell('7102', 0.95),
  startDate: cell('2026-10-05'),
  endDate: cell('2026-10-08'),
  odometerStart: cell('412,300'),
  odometerEnd: cell('413500'),
  personalKm: cell('20'),
  fuel: [
    { date: cell('2026-10-05'), station: cell('TA'), city: cell('Brandon'), region: cell('MB'), quantity: cell('300.5'), unit: cell('L') },
    { date: cell('2026-10-07'), station: cell('Pilot'), city: cell('Grand Forks'), region: cell('ND'), quantity: cell('100', 0.6), unit: cell('gal') },
  ],
  reefer: [{ date: cell('2026-10-06'), station: cell('Co-op'), city: cell('Brandon'), region: cell('MB'), quantity: cell('40'), unit: cell('L') }],
  def: [],
  stops: [
    { date: cell('2026-10-05'), city: cell('Winnipeg'), region: cell('MB'), customer: cell('Acme Foods'), trailer: cell('R5007'), trailerDitto: false, flags: { value: ['loaded'], confidence: 0.8 } },
    { date: cell('2026-10-06'), city: cell('Fargo'), region: cell('ND'), customer: cell('Beta Cold'), trailer: cell(null, 0), trailerDitto: true, flags: { value: ['live_unload'], confidence: 0.8 } },
    { date: cell('2026-10-07'), city: cell('Regina'), region: cell('SK'), customer: cell('Gamma Ltd'), trailer: cell('R5020', 0.8), trailerDitto: false, flags: { value: [], confidence: 0.9 } },
  ],
  expenses: [{ date: cell('2026-10-06'), unit: cell('7102'), description: cell('Border fee'), cad: cell(null, 0), usd: cell('50.80'), location: cell('Pembina') }],
  layovers: [{ date: cell('2026-10-07 to 2026-10-08'), location: cell('Regina') }],
  notes: 'Second fuel quantity is smudged.',
})

interface Request1 {
  model: string
  images: number
  system: string
}
/** A stand-in for OpenRouter that records what it was asked and answers with `payload`. */
function fakeModel(payload: unknown, status = 200) {
  const requests: Request1[] = []
  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string; messages: { content: unknown }[] }
    requests.push({ model: body.model, images: (body.messages[1]!.content as { type: string }[]).filter((p) => p.type === 'image_url').length, system: String(body.messages[0]!.content) })
    return new Response(JSON.stringify({ model: body.model, usage: { cost: 0.055 }, choices: [{ message: { content: JSON.stringify(payload) } }] }), { status })
  }) as typeof fetch
  return { fetcher, requests }
}

const verifyQueued: unknown[] = []
const samsaraQueue = { send: async (m: unknown) => void verifyQueued.push(m), sendBatch: async (ms: { body: unknown }[]) => void verifyQueued.push(...ms.map((m) => m.body)) } as unknown as Queue
const extractionQueue = { send: async () => undefined, sendBatch: async () => undefined } as unknown as Queue
const testEnv = { ...env, OPENROUTER_API_KEY: 'k', EXTRACTION_MODEL: 'wo/model', TRIP_EXTRACTION_MODEL: '', TELEGRAM_BOT_TOKEN: '', SAMSARA_QUEUE: samsaraQueue, EXTRACTION_QUEUE: extractionQueue } as Env

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
    { ...testEnv, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

/** An envelope that arrived as two photos (front, back) in one document. */
async function seedEnvelope(id = 'd1', pages: { side: 'front' | 'back'; mime: string }[] = [{ side: 'front', mime: 'image/jpeg' }, { side: 'back', mime: 'image/jpeg' }], docType = 'trip_sheet') {
  const keys = pages.map((p) => `documents/${id}/${p.side}`)
  for (const [i, p] of pages.entries()) await env.FILES.put(keys[i]!, new Uint8Array([i + 1, 7]), { httpMetadata: { contentType: p.mime } })
  await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, r2_key, status, telegram_chat_id, telegram_message_id) VALUES (?, ?, 'telegram', ?, 'received', 555, 9)`).bind(id, docType, keys[0]).run()
  for (const [i, p] of pages.entries()) await env.DB.prepare(`INSERT INTO document_pages (id, document_id, page_no, side, r2_key, mime) VALUES (?, ?, ?, ?, ?, ?)`).bind(`${id}-p${i + 1}`, id, i + 1, p.side, keys[i], p.mime).run()
}

const docStatus = async (id = 'd1') => (await env.DB.prepare(`SELECT status FROM documents WHERE id = ?`).bind(id).first<{ status: string }>())?.status
const tripOf = async (docId = 'd1') => (await loadTripRows(env.DB, 'WHERE t.document_id = ?', [docId]))[0]
const flagsOf = async (tripId: string) =>
  (await env.DB.prepare(`SELECT rule, severity, detail, evidence FROM data_flags WHERE record_table = 'trips' AND record_id = ? ORDER BY rule, detail`).bind(tripId).all<{ rule: string; severity: string; detail: string; evidence: string }>()).results.map((f) => ({
    ...f,
    field: (JSON.parse(f.evidence) as { field: string | null }).field,
  }))

const WPG = { address: '1000 Logan Ave, Winnipeg, MB', city: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.91, lon: -97.2, placeId: 'g-wpg', precision: 'address' }
const REG = { address: '200 Ring Rd, Regina, SK', city: 'Regina', region: 'SK', country: 'CA', lat: 50.45, lon: -104.62, placeId: null, precision: 'city' }
/** `n` planned loads for the same customer and lane, numbered by dispatch. */
async function dispatches(n = 1) {
  const customer = await json<Customer>(await call('/customers', 'POST', { name: 'Acme Foods', defaultCurrency: 'CAD', defaultRateType: 'flat' }))
  const wpg = await json<Location>(await call('/locations', 'POST', WPG))
  const reg = await json<Location>(await call('/locations', 'POST', REG))
  const out: Dispatch[] = []
  for (let i = 0; i < n; i++)
    out.push(
      await json<Dispatch>(
        await call('/dispatches', 'POST', { customerId: customer.id, originId: wpg.id, destinationId: reg.id, portId: null, rateType: 'flat', unitPriceMinor: 250_000, currency: 'CAD', driverId: 'd1', unitId: 'u9102', pickupOn: '2026-10-05', deliveryOn: '2026-10-08' }),
      ),
    )
  return out
}

const blankTrip = (over: Partial<TripRow>): TripRow => ({
  id: newTripId(),
  tripNumbers: ['1'],
  unitId: 'u9102',
  rawUnitText: '7102',
  drivers: [],
  startDate: '2026-09-01',
  endDate: '2026-09-02',
  startAt: '2026-09-01T13:00:00.000Z',
  endAt: '2026-09-02T23:00:00.000Z',
  odometerStartKm: 100,
  odometerEndKm: 200,
  personalKm: 0,
  rateMinorPerMile: null,
  dispatchIds: [],
  fuel: [],
  stops: [],
  expenses: [],
  layovers: [],
  samsaraKm: null,
  reviewStatus: 'needs_review',
  documentId: null,
  ...over,
})

beforeEach(async () => {
  verifyQueued.length = 0
  const sql = [
    `DELETE FROM change_log`,
    `DELETE FROM trip_dispatches`,
    `DELETE FROM trip_expense_units`,
    `DELETE FROM trip_expenses`,
    `DELETE FROM trip_numbers`,
    `DELETE FROM trip_drivers`,
    `DELETE FROM trip_fuel_lines`,
    `DELETE FROM trip_stops`,
    `DELETE FROM trip_layovers`,
    `DELETE FROM fuel_purchases`,
    `DELETE FROM work_order_units`,
    `DELETE FROM work_orders`,
    `DELETE FROM trips`,
    `DELETE FROM data_flags`,
    `DELETE FROM field_corrections`,
    `DELETE FROM extractions`,
    `DELETE FROM document_pages`,
    `DELETE FROM documents`,
    `DELETE FROM app_settings`,
    `DELETE FROM dispatch_edits`,
    `DELETE FROM order_edits`,
    `DELETE FROM dispatch_charges`,
    `DELETE FROM order_trips`,
    `DELETE FROM order_customers`,
    `DELETE FROM orders`,
    `DELETE FROM dispatch_dead_miles`,
    `DELETE FROM dispatches`,
    `DELETE FROM locations`,
    `DELETE FROM customers`,
    `DELETE FROM route_cache`,
    `DELETE FROM driver_aliases`,
    `DELETE FROM drivers`,
    `DELETE FROM unit_aliases`,
    `DELETE FROM units`,
    `DELETE FROM fx_rates`,
    `UPDATE capture_limits SET monthly_limit = 300 WHERE doc_type = 'trip_sheet'`,
    `INSERT INTO units (id, unit_number, kind, status) VALUES ('u9102', '7102', 'truck', 'active'), ('u9107', '7107', 'truck', 'active'), ('t2007', 'R5007', 'trailer', 'active'), ('t2020', '2020', 'trailer', 'active')`,
    `INSERT INTO drivers (id, name, status) VALUES ('d1', 'Ravi Patel', 'active'), ('d2', 'Chen Wei', 'active')`,
    `INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-05', 1370000)`,
  ]
  for (const q of sql) await env.DB.prepare(q).run().catch((e: unknown) => { throw new Error(`${q}: ${String(e)}`) })
})

describe('reading a trip envelope', () => {
  it('sends both photos in one call to the trip model, not the work-order model', async () => {
    await seedEnvelope()
    const m = fakeModel(envelope())
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: false }, m.fetcher)).toBe('done')
    expect(m.requests).toHaveLength(1)
    expect(m.requests[0]).toMatchObject({ model: DEFAULT_TRIP_MODEL, images: 2 })
    expect(m.requests[0]!.system).toContain('TRIP ENVELOPE')

    await seedEnvelope('d2')
    const m2 = fakeModel(envelope(['7001']))
    await extractDocument({ ...testEnv, TRIP_EXTRACTION_MODEL: 'vendor/other-model' } as Env, 'd2', { lastAttempt: false }, m2.fetcher)
    expect(m2.requests[0]!.model).toBe('vendor/other-model')
  })

  it('turns a received envelope into a draft trip for review: truck, driver, dates, odometers, lines, provenance', async () => {
    await seedEnvelope()
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)).toBe('done')
    expect(await docStatus()).toBe('needs_review')

    const t = (await tripOf())!
    expect(t).toMatchObject({ tripNumbers: ['1644'], unitId: 'u9102', rawUnitText: '7102', startDate: '2026-10-05', endDate: '2026-10-08', odometerStartKm: 412300, odometerEndKm: 413500, personalKm: 20, reviewStatus: 'needs_review', documentId: 'd1' })
    expect(t.startAt).toBe('2026-10-05T13:00:00.000Z')
    // the driver is matched to the list, the name as written is kept with its confidence
    expect(t.drivers).toEqual([{ id: 'd1', read: 'Ravi Patel', confidence: 0.9 }])
    // fuel in review-form order: diesel, then reefer; quantity and unit as written (gallons are converted when viewed)
    expect(t.fuel.map((f) => [f.kind, f.date, f.station, f.region, f.qty, f.qtyUnit])).toEqual([
      ['diesel', '2026-10-05', 'TA', 'MB', 300.5, 'L'],
      ['diesel', '2026-10-07', 'Pilot', 'ND', 100, 'gal'],
      ['reefer', '2026-10-06', 'Co-op', 'MB', 40, 'L'],
    ])
    // a trailer is only resolved by number or approved alias: the ditto line carries R5007 down, R5020 stays as written
    expect(t.stops.map((s) => [s.city, s.trailerId, s.rawTrailerText, s.marks])).toEqual([
      ['Winnipeg', 't2007', 'R5007', ['loaded']],
      ['Fargo', 't2007', 'R5007', ['live_unload']],
      ['Regina', null, 'R5020', []],
    ])
    // USD as written is the original; CAD is the Bank of Canada figure for the day (rate of the 5th, the latest on or before the 6th)
    expect(t.expenses[0]).toMatchObject({ unitIds: ['u9102'], usdWrittenMinor: 5080, cadWrittenMinor: null, category: 'border', location: 'Pembina' })
    expect(t.expenses[0]!.money).toMatchObject({ currencyOriginal: 'USD', amountOriginalMinor: 5080, amountCadMinor: 6960, fxRateDate: '2026-10-05' })
    expect(t.layovers).toMatchObject([{ from: '2026-10-07', to: '2026-10-08', location: 'Regina' }])

    // extraction: the model's JSON untouched, what was read per screen path, and confidence per path
    const ext = (await env.DB.prepare(`SELECT model, raw_output, field_confidence, cost_micro FROM extractions WHERE document_id = 'd1'`).first<{ model: string; raw_output: string; field_confidence: string; cost_micro: number }>())!
    expect(ext).toMatchObject({ model: DEFAULT_TRIP_MODEL, cost_micro: 55_000 })
    const raw = JSON.parse(ext.raw_output) as { model: Record<string, unknown>; read: Record<string, string | null> }
    expect(raw.model.truck).toEqual(cell('7102', 0.95))
    expect(raw.read).toMatchObject({ unit: '7102', 'drivers.0': 'Ravi Patel', odometerStartKm: '412,300', 'fuel.1.qty': '100', 'fuel.1.unit': 'gal', 'stops.2.trailer': 'R5020', 'expenses.0.usd': '50.80' })
    const conf = JSON.parse(ext.field_confidence) as Record<string, number>
    expect(conf).toMatchObject({ tripNumbers: 0.92, unit: 0.95, odometerEndKm: 0.9, 'fuel.1.qty': 0.6, 'stops.0.trailer': 0.9 })
    expect(conf['stops.2.trailer']).toBeCloseTo(0.4) // an unresolved trailer is amber/red whatever the model thought
    expect(conf['drivers.0']).toBe(0.9)
  })

  it('shows up on the review screen with the gallons converted, the photos and the flags by field', async () => {
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    const detail = await json<DocumentDetail>(await call('/documents/d1'))
    expect(detail.backImageUrl).toBe('/api/documents/d1/photo?page=2')
    const trip = detail.trip!
    expect(trip.fuel.map((f) => f.litres)).toEqual([300.5, 378.54, 40])
    expect(trip.totals.dieselL).toBe(679.04)
    expect(trip.km).toBe(1200)
    expect(detail.tripConfidence!['fuel.1.qty']).toBe(0.6)
    expect(detail.tripRead!['stops.2.trailer']).toBe('R5020')
    expect(detail.flags.find((f) => f.rule === 'trailer_unresolved')).toMatchObject({ field: 'stops.2.trailer', severity: 'warning' })
    // the document list counts them, and the queue entry is labelled by trip number and truck
    const { results } = await env.DB.prepare(`SELECT COUNT(*) AS n FROM data_flags WHERE record_table = 'trips' AND status = 'open'`).all<{ n: number }>()
    expect(results[0]!.n).toBeGreaterThan(0)
    const queue = await json<{ id: string; recordLabel: string; openFlags: number }[]>(await call('/documents?status=needs_review'))
    expect(queue.find((q) => q.id === 'd1')).toMatchObject({ recordLabel: 'Trip 1644 · 7102' })
  })

  it('raises flags that name the review field: unresolved trailer, the model\'s note, and nothing else for a clean sheet', async () => {
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    const flags = await flagsOf((await tripOf())!.id)
    expect(flags.map((f) => [f.rule, f.field, f.severity])).toEqual([
      ['reader_note', null, 'info'],
      ['trailer_unresolved', 'stops.2.trailer', 'warning'],
    ])
  })

  it('links the dispatch whose number is on the envelope, and skips one that another envelope already carries', async () => {
    const [d, other] = (await dispatches(2)) as [Dispatch, Dispatch]
    const earlier = blankTrip({ tripNumbers: [other.number] })
    await env.DB.batch([...tripSaveStmts(env.DB, earlier), ...tripLinkStmts(env.DB, earlier.id, [other.id], 'confirmed')])
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope([`#${d.number}`, other.number])).fetcher)
    const t = (await tripOf())!
    expect(t.dispatchIds).toEqual([d.id])
    expect(await env.DB.prepare(`SELECT linked_by FROM trip_dispatches WHERE dispatch_id = ?`).bind(d.id).first()).toEqual({ linked_by: 'trip_number' })
    expect((await env.DB.prepare(`SELECT trip_id FROM trip_dispatches WHERE dispatch_id = ?`).bind(other.id).first<{ trip_id: string }>())?.trip_id).toBe(earlier.id) // untouched
    const detail = await json<DocumentDetail>(await call('/documents/d1'))
    expect(detail.trip!.earningsCadMinor).toBe(250_000)
  })

  it('records the change topics and queues the Samsara check for the new trip', async () => {
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    const t = (await tripOf())!
    const topics = (await env.DB.prepare(`SELECT DISTINCT topic FROM change_log`).all<{ topic: string }>()).results.map((r) => r.topic)
    expect(topics).toEqual(expect.arrayContaining(['documents', 'trips', 'flags']))
    expect(verifyQueued).toContainEqual({ job: 'verify_trip', tripId: t.id })
  })
})

describe('doubts become flags, never silent guesses', () => {
  it('keeps an unknown truck and driver as written, flagged on their fields', async () => {
    await seedEnvelope()
    const x = { ...envelope(), truck: cell('7199', 0.9), primaryDriver: cell('Zed Nobody', 0.9), secondaryDriver: cell('Chen Wei', 0.8) }
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(x).fetcher)
    const t = (await tripOf())!
    expect(t).toMatchObject({ unitId: null, rawUnitText: '7199' })
    expect(t.drivers.map((d) => [d.id, d.read])).toEqual([[null, 'Zed Nobody'], ['d2', 'Chen Wei']])
    const flags = await flagsOf(t.id)
    expect(flags.find((f) => f.rule === 'unit_unresolved')).toMatchObject({ field: 'unit', severity: 'warning' })
    expect(flags.find((f) => f.rule === 'driver_unresolved')).toMatchObject({ field: 'drivers.0' })
    const conf = JSON.parse((await env.DB.prepare(`SELECT field_confidence FROM extractions WHERE document_id = 'd1'`).first<{ field_confidence: string }>())!.field_confidence) as Record<string, number>
    expect(conf.unit).toBeLessThan(0.5)
    expect(conf['drivers.0']).toBe(0)
  })

  it('matches a driver name without the number written beside it, but leaves two equally good matches to a person', async () => {
    await env.DB.prepare(`INSERT INTO drivers (id, name, status) VALUES ('d3', 'Sam Singh', 'active'), ('d4', 'Sam Sharma', 'active'), ('d5', 'Lee Ortiz', 'active')`).run()
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel({ ...envelope(), primaryDriver: cell('Lee O 6911', 0.9), secondaryDriver: cell('Chen Wei 4410', 0.9) }).fetcher)
    expect((await tripOf())!.drivers).toMatchObject([{ id: 'd5', read: 'Lee O 6911' }, { id: 'd2', read: 'Chen Wei 4410' }])

    await seedEnvelope('d2')
    await extractDocument(testEnv, 'd2', { lastAttempt: false }, fakeModel({ ...envelope(['6700']), primaryDriver: cell('Sam S', 0.9), secondaryDriver: cell(null, 0) }).fetcher)
    const t = (await tripOf('d2'))!
    expect(t.drivers).toMatchObject([{ id: null, read: 'Sam S' }])
    expect((await flagsOf(t.id)).find((f) => f.rule === 'driver_unresolved')!.detail).toMatch(/could be Sam (Sharma|Singh) or Sam (Sharma|Singh)/)
  })

  it('does not resolve a trailer spelling nobody approved, but does once a manager approves the alias', async () => {
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    expect((await tripOf())!.stops[2]!.trailerId).toBeNull()
    await env.DB.prepare(`INSERT INTO unit_aliases (alias, unit_id) VALUES ('r5020', 't2020')`).run()
    await seedEnvelope('d2')
    await extractDocument(testEnv, 'd2', { lastAttempt: false }, fakeModel(envelope(['6700'])).fetcher)
    expect((await tripOf('d2'))!.stops[2]).toMatchObject({ trailerId: 't2020', rawTrailerText: 'R5020' })
  })

  it('a missing date uses today and raises an error flag; with dated lines they stand in, as a warning', async () => {
    await seedEnvelope()
    const bare = { ...envelope(), startDate: cell(null, 0), endDate: cell('Oct 8', 0.4), fuel: [], reefer: [], stops: [], expenses: [], layovers: [] }
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(bare).fetcher)
    const t = (await tripOf())!
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Winnipeg' }).format(new Date())
    expect([t.startDate, t.endDate]).toEqual([today, today])
    const flags = await flagsOf(t.id)
    expect(flags.filter((f) => f.rule === 'date_missing').map((f) => [f.field, f.severity])).toEqual([['endDate', 'error'], ['startDate', 'error']])
    expect(JSON.parse((await env.DB.prepare(`SELECT raw_output FROM extractions WHERE document_id = 'd1'`).first<{ raw_output: string }>())!.raw_output).read.endDate).toBe('Oct 8') // as written
    // an error blocks approval until a person sets the date
    const blocked = await call('/trips/review-status', 'POST', { ids: [t.id], status: 'approved' })
    expect(blocked.status).toBe(422)

    await seedEnvelope('d2')
    const fromLines = { ...envelope(['6700']), startDate: cell(null, 0), endDate: cell(null, 0) }
    await extractDocument(testEnv, 'd2', { lastAttempt: false }, fakeModel(fromLines).fetcher)
    const t2 = (await tripOf('d2'))!
    expect([t2.startDate, t2.endDate]).toEqual(['2026-10-05', '2026-10-07'])
    expect((await flagsOf(t2.id)).filter((f) => f.rule === 'date_missing').map((f) => [f.field, f.severity])).toEqual([['endDate', 'warning'], ['startDate', 'warning']])
  })

  it('flags an odometer that does not carry on from the truck\'s previous trip, or into its next one', async () => {
    await env.DB.batch([
      ...tripSaveStmts(env.DB, blankTrip({ tripNumbers: ['6600'], startDate: '2026-09-20', endDate: '2026-09-25', odometerStartKm: 410_000, odometerEndKm: 411_000 })),
      ...tripSaveStmts(env.DB, blankTrip({ tripNumbers: ['6700'], startDate: '2026-10-12', endDate: '2026-10-14', odometerStartKm: 413_000, odometerEndKm: 415_000 })),
      ...tripSaveStmts(env.DB, blankTrip({ unitId: 'u9107', rawUnitText: '7107', tripNumbers: ['6601'], startDate: '2026-09-25', endDate: '2026-09-30', odometerStartKm: 1, odometerEndKm: 2 })), // another truck: ignored
    ])
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    const flags = await flagsOf((await tripOf())!.id)
    const prev = flags.find((f) => f.field === 'odometerStartKm')!
    expect(prev).toMatchObject({ rule: 'odometer_gap', severity: 'warning' })
    expect(prev.detail).toContain('411,000')
    expect(flags.find((f) => f.field === 'odometerEndKm')).toMatchObject({ rule: 'odometer_regression' }) // the next trip starts at 413,000, 500 km before this one ended
  })

  it('stays quiet when the odometer carries on within a few hundred km', async () => {
    await env.DB.batch(tripSaveStmts(env.DB, blankTrip({ tripNumbers: ['6600'], startDate: '2026-09-20', endDate: '2026-09-25', odometerStartKm: 411_000, odometerEndKm: 412_100 })))
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    expect((await flagsOf((await tripOf())!.id)).filter((f) => f.rule.startsWith('odometer'))).toEqual([])
  })

  it('flags a USD expense dated before any exchange rate is synced, and an expense unit that is not on the list', async () => {
    await seedEnvelope()
    const x = { ...envelope(), expenses: [{ date: cell('2026-10-01'), unit: cell('7102/R9999'), description: cell('Toll'), cad: cell(null, 0), usd: cell('12.00'), location: cell('Fargo') }] }
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(x).fetcher)
    const t = (await tripOf())!
    expect(t.expenses[0]!.money.amountCadMinor).toBeNull()
    expect(t.expenses[0]).toMatchObject({ unitIds: ['u9102'], rawUnitText: '7102/R9999', category: 'toll' })
    const flags = await flagsOf(t.id)
    expect(flags.find((f) => f.rule === 'fx_missing')).toMatchObject({ field: 'expenses.0.usd' })
    expect(flags.find((f) => f.rule === 'unit_unresolved' && f.field === 'expenses.0.unit')).toBeTruthy()
  })

  it('a blank fuel quantity keeps its line (so paths line up), with an error on that cell', async () => {
    await seedEnvelope()
    const x = { ...envelope(), fuel: [{ date: cell('2026-10-05'), station: cell('TA'), city: cell('Brandon'), region: cell('MB'), quantity: cell(null, 0), unit: cell('L') }] }
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(x).fetcher)
    const t = (await tripOf())!
    expect(t.fuel[0]).toMatchObject({ qty: 0, station: 'TA' })
    expect((await flagsOf(t.id)).find((f) => f.field === 'fuel.0.qty')).toMatchObject({ rule: 'missing_value', severity: 'error' })
    const conf = JSON.parse((await env.DB.prepare(`SELECT field_confidence FROM extractions WHERE document_id = 'd1'`).first<{ field_confidence: string }>())!.field_confidence) as Record<string, number>
    expect(conf['fuel.0.qty']).toBe(0)
  })

  it('a unit that was not written is taken from the country and shown as a guess', async () => {
    await seedEnvelope()
    const x = { ...envelope(), reefer: [], fuel: [{ date: cell('2026-10-07'), station: cell('Pilot'), city: cell('Fargo'), region: cell('ND'), quantity: cell('100'), unit: cell(null, 0) }] }
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(x).fetcher)
    const t = (await tripOf())!
    expect(t.fuel[0]).toMatchObject({ qty: 100, qtyUnit: 'gal' })
    const conf = JSON.parse((await env.DB.prepare(`SELECT field_confidence FROM extractions WHERE document_id = 'd1'`).first<{ field_confidence: string }>())!.field_confidence) as Record<string, number>
    expect(conf['fuel.0.unit']).toBe(0.6)
    expect((await flagsOf(t.id)).find((f) => f.rule === 'fuel_unit_inferred')).toMatchObject({ field: 'fuel.0.unit', severity: 'info' })
  })
})

describe('whatever the model returns, the document reaches review', () => {
  it('garbage becomes a blank draft trip with its errors flagged, not a failed document', async () => {
    await seedEnvelope()
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: true }, fakeModel({ hello: 'world', fuel: 'none' }).fetcher)).toBe('done')
    expect(await docStatus()).toBe('needs_review')
    const t = (await tripOf())!
    expect(t).toMatchObject({ tripNumbers: [], unitId: null, odometerStartKm: null, fuel: [], stops: [] })
    const rules = (await flagsOf(t.id)).map((f) => f.rule)
    expect(rules).toEqual(expect.arrayContaining(['date_missing', 'missing_value']))
  })

  it('reads the sides when the model nests them under front / back', async () => {
    await seedEnvelope()
    const e = envelope()
    const { stops, expenses, layovers, ...front } = e
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel({ front, back: { stops, expenses, layovers } }).fetcher)
    const t = (await tripOf())!
    expect(t).toMatchObject({ unitId: 'u9102' })
    expect(t.stops).toHaveLength(3)
    expect(JSON.parse((await env.DB.prepare(`SELECT raw_output FROM extractions WHERE document_id = 'd1'`).first<{ raw_output: string }>())!.raw_output).model.stops).toHaveLength(3)
  })

  it('a single photo (an old document with no page rows) is still read, with a note that the back is missing', async () => {
    await env.FILES.put('documents/solo/original', new Uint8Array([1]), { httpMetadata: { contentType: 'image/png' } })
    await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, r2_key, status) VALUES ('solo', 'trip_sheet', 'web', 'documents/solo/original', 'received')`).run()
    const m = fakeModel(envelope())
    expect(await extractDocument(testEnv, 'solo', { lastAttempt: false }, m.fetcher)).toBe('done')
    expect(m.requests[0]!.images).toBe(1)
    expect((await flagsOf((await tripOf('solo'))!.id)).some((f) => /Only one side/.test(f.detail))).toBe(true)
  })

  it('fails the envelope when one of its photos is not an image or is missing', async () => {
    await seedEnvelope('pdf', [{ side: 'front', mime: 'image/jpeg' }, { side: 'back', mime: 'application/pdf' }])
    expect(await extractDocument(testEnv, 'pdf', { lastAttempt: false }, fakeModel(envelope()).fetcher)).toBe('failed')
    await seedEnvelope('gone')
    await env.FILES.delete('documents/gone/back')
    expect(await extractDocument(testEnv, 'gone', { lastAttempt: false }, fakeModel(envelope()).fetcher)).toBe('failed')
    expect(await docStatus('gone')).toBe('failed')
  })
})

describe('retries, limits and work orders', () => {
  it('a rate limit retries, then the last attempt marks the document failed and creates no trip', async () => {
    await seedEnvelope()
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel({}, 429).fetcher)).toBe('retry')
    expect(await docStatus()).toBe('received')
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: true }, fakeModel({}, 429).fetcher)).toBe('failed')
    expect(await docStatus()).toBe('failed')
    expect(await tripOf()).toBeUndefined()
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM extractions`).first<{ n: number }>())!.n).toBe(0)
  })

  it('a dropped connection is retryable, a 400 is not', async () => {
    await seedEnvelope()
    const down = (async () => {
      throw new TypeError('network down')
    }) as typeof fetch
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: false }, down)).toBe('retry')
    expect(await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel({}, 400).fetcher)).toBe('failed')
  })

  it('over the month\'s trip-sheet limit the envelope is kept but not read', async () => {
    await env.DB.prepare(`UPDATE capture_limits SET monthly_limit = 1 WHERE doc_type = 'trip_sheet'`).run()
    await seedEnvelope('used')
    expect(await enqueueExtraction(testEnv, 'used', 'trip_sheet')).toBe('queued')
    await seedEnvelope('over')
    expect(await enqueueExtraction(testEnv, 'over', 'trip_sheet')).toBe('held')
    expect((await env.DB.prepare(`SELECT held_reason FROM documents WHERE id = 'over'`).first<{ held_reason: string }>())?.held_reason).toBe('monthly_limit')
    const m = fakeModel(envelope())
    expect(await extractDocument(testEnv, 'over', { lastAttempt: false }, m.fetcher)).toBe('skipped')
    expect(m.requests).toHaveLength(0)
  })

  it('once the month\'s model budget is spent the envelope waits instead of being read', async () => {
    await seedEnvelope('earlier')
    await env.DB.prepare(`INSERT INTO extractions (id, document_id, model, raw_output, cost_micro) VALUES ('x1', 'earlier', 'm', '{}', 20000)`).run()
    await seedEnvelope()
    const m = fakeModel(envelope())
    expect(await extractDocument({ ...testEnv, MODEL_BUDGET_USD: '0.01' } as Env, 'd1', { lastAttempt: false }, m.fetcher)).toBe('skipped')
    expect(m.requests).toHaveLength(0)
    expect((await env.DB.prepare(`SELECT held_reason, status FROM documents WHERE id = 'd1'`).first())).toEqual({ held_reason: 'monthly_limit', status: 'received' })
  })

  it('work orders still read from one photo with the work-order model, next to envelopes', async () => {
    await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, r2_key, status, created_at) VALUES ('wo1', 'work_order', 'web', 'documents/wo1/original', 'received', '2026-01-01T00:00:00.000Z')`).run()
    await env.FILES.put('documents/wo1/original', new Uint8Array([9]), { httpMetadata: { contentType: 'image/jpeg' } })
    await seedEnvelope()
    const seen: Request1[] = []
    const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: unknown }[] }
      const isTrip = String(body.messages[0]!.content).includes('TRIP ENVELOPE')
      const m = fakeModel(isTrip ? envelope() : { legacyNumber: cell('1187'), openedOn: cell('2026-09-18'), units: cell('7102'), repairsText: cell('Tires'), amount: cell('100.00') })
      const res = await m.fetcher(url, init)
      seen.push(...m.requests)
      return res
    }) as typeof fetch
    expect(await runExtractionBatch(testEnv, fetcher)).toBe(2)
    expect(seen.map((r) => [r.model, r.images]).sort()).toEqual([[DEFAULT_TRIP_MODEL, 2], ['wo/model', 1]].sort())
    expect(await docStatus('wo1')).toBe('needs_review')
    expect(await docStatus('d1')).toBe('needs_review')
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM work_orders`).first<{ n: number }>())!.n).toBe(1)
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM trips`).first<{ n: number }>())!.n).toBe(1)
  })
})

describe('callModel', () => {
  const photo = (n: number) => ({ bytes: new Uint8Array([n, n]).buffer as ArrayBuffer, mime: 'image/jpeg' })
  it('sends every photo in order, takes a model per call, and still accepts a single image', async () => {
    const m = fakeModel({ ok: 1 })
    await callModel({ OPENROUTER_API_KEY: 'k', EXTRACTION_MODEL: 'wo/model' }, { system: 's', user: 'u', images: [photo(1), photo(2)], model: 'x/y' }, m.fetcher)
    await callModel({ OPENROUTER_API_KEY: 'k', EXTRACTION_MODEL: 'wo/model' }, { system: 's', user: 'u', image: photo(3) }, m.fetcher)
    expect(m.requests.map((r) => [r.model, r.images])).toEqual([['x/y', 2], ['wo/model', 1]])
    await expect(callModel({ OPENROUTER_API_KEY: 'k', EXTRACTION_MODEL: '' }, { system: 's', user: 'u' }, m.fetcher)).rejects.toBeInstanceOf(ExtractionError)
  })
})

describe('telling the person who sent the envelope', () => {
  function telegram() {
    const sent: { text: string; reply: number | undefined }[] = []
    const fetcher = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { text: string; reply_parameters?: { message_id: number } }
      sent.push({ text: body.text, reply: body.reply_parameters?.message_id })
      return Response.json({ ok: true, result: { message_id: 1 } })
    }) as typeof fetch
    return { sent, fetcher }
  }
  const botEnv = { ...testEnv, TELEGRAM_BOT_TOKEN: 'tok', APP_URL: 'https://fleet.test' } as Env

  it('says the envelope was read, which trip and truck, how many things to check, and links to its review screen', async () => {
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: false }, fakeModel(envelope()).fetcher)
    const t = telegram()
    await notifyExtraction(botEnv, 'd1', 'done', t.fetcher)
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.text).toContain('Trip 1644 · truck 7102 read.')
    expect(t.sent[0]!.text).toContain('1 thing to check.') // the unapproved trailer; the model's note is info
    expect(t.sent[0]!.text).toContain('https://fleet.test/review/d1')
    expect(t.sent[0]!.reply).toBe(9)
  })

  it('says when an envelope could not be read', async () => {
    await seedEnvelope()
    await extractDocument(testEnv, 'd1', { lastAttempt: true }, fakeModel({}, 500).fetcher)
    const t = telegram()
    await notifyExtraction(botEnv, 'd1', 'failed', t.fetcher)
    expect(t.sent[0]!.text).toContain("Couldn't read this trip sheet")
  })
})
