// Weekly Petro-Pass purchases. The office uploads the file; every purchase is saved as it is. The card list says which
// truck each fuel card is in. Trip sheets pick the purchases up later (trip tables come with the trip-sheet work).
import { Hono } from 'hono'
import { z } from 'zod'
import type { FuelCardRow, FuelCheck, FuelPurchase, FuelReport, FuelSyncStatus, FuelUploadResult } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { cancelCardStmts, importFuelFile, setCardUnit } from '../fuelPurchases/import'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'

export const fuelRoutes = new Hono<AppEnv>()

interface PurchaseRow {
  id: string
  at: string
  card: string
  station: string
  city: string
  region: string
  product: FuelPurchase['product']
  litres: number
  aOrig: number | null
  cur: 'CAD' | 'USD' | null
  curSrc: 'explicit' | 'assumed' | null
  aCad: number | null
  fxRate: number | null
  fxDate: string | null
  fxProv: number
  tripId: string | null
  tripLabel: string | null
  checkStatus: FuelCheck | null
  reportId: string
  unitId: string | null
  unitNumber: string | null
  unitKind: 'truck' | 'trailer' | null
  hasFlag: number
}

const PROBLEM: FuelCheck[] = ['no_unit', 'no_trip_line', 'far_from_truck', 'duplicate']

function checkOf(r: PurchaseRow): { check: FuelCheck; detail: string | null } {
  if (!r.unitId) return { check: 'no_unit', detail: 'This card is not in the card list yet. Add it on the Cards tab and the truck fills in.' }
  const check = r.checkStatus ?? 'no_trip'
  return { check, detail: check === 'no_trip' ? 'Waiting for the trip sheet that covers this date.' : null }
}

fuelRoutes.get('/fuel/purchases', async (c) => {
  const q = c.req.query()
  const kind = q.kind === 'truck' || q.kind === 'trailer' ? q.kind : 'all'
  const want = q.check ?? 'all'
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.purchased_at AS at, p.card, p.station, p.city, p.region, p.kind AS product, p.litres,
            p.amount_original_minor AS aOrig, p.currency_original AS cur, p.currency_source AS curSrc, p.amount_cad_minor AS aCad,
            p.fx_rate_micro AS fxRate, p.fx_rate_date AS fxDate, p.fx_provisional AS fxProv, p.trip_id AS tripId,
            p.check_status AS checkStatus, p.upload_id AS reportId,
            (SELECT 'Trip ' || COALESCE((SELECT n.number FROM trip_numbers n WHERE n.trip_id = tr.id ORDER BY n.position LIMIT 1), '—') || ' · ' || COALESCE(tu.unit_number, NULLIF(tr.raw_unit_text, ''), '?')
               FROM trips tr LEFT JOIN units tu ON tu.id = tr.unit_id WHERE tr.id = p.trip_id) AS tripLabel, p.unit_id AS unitId, u.unit_number AS unitNumber, u.kind AS unitKind,
            EXISTS (SELECT 1 FROM data_flags f WHERE f.record_table = 'fuel_purchases' AND f.record_id = p.id AND f.status = 'open' AND f.severity <> 'info') AS hasFlag
       FROM fuel_purchases p LEFT JOIN units u ON u.id = p.unit_id
      WHERE p.local_date BETWEEN ?1 AND ?2 AND (?3 IS NULL OR p.unit_id = ?3) AND (?4 = 'all' OR u.kind = ?4)
      ORDER BY p.purchased_at DESC
      LIMIT 5000`,
  )
    .bind(q.from ?? '0000-01-01', q.to ?? '9999-12-31', q.unit || null, kind)
    .all<PurchaseRow>()

  const out: FuelPurchase[] = []
  for (const r of results) {
    const { check, detail } = checkOf(r)
    if (want === 'issues' ? !(PROBLEM.includes(check) || r.hasFlag) : want !== 'all' && want !== check) continue
    out.push({
      id: r.id,
      at: r.at,
      unit: r.unitId ? { id: r.unitId, unitNumber: r.unitNumber!, kind: r.unitKind! } : null,
      card: r.card,
      station: r.station,
      city: r.city,
      region: r.region,
      product: r.product,
      litres: r.litres,
      unitPriceMinor: r.aOrig != null && r.litres > 0 ? Math.round(r.aOrig / r.litres) : 0,
      money: { amountOriginalMinor: r.aOrig, currencyOriginal: r.cur, currencySource: r.curSrc, amountCadMinor: r.aCad, fxRateMicro: r.fxRate, fxRateDate: r.fxDate, fxProvisional: r.fxProv === 1 },
      tripId: r.tripId,
      tripLabel: r.tripLabel,
      check,
      checkDetail: detail,
      reportId: r.reportId,
    })
  }
  return c.json(out)
})

fuelRoutes.get('/fuel/status', async (c) => {
  const db = c.env.DB
  const [{ results: uploads }, counts] = await Promise.all([
    db
      .prepare(
        `SELECT id, created_at AS receivedAt, filename, row_count AS rows, duplicate_count AS duplicates, new_count AS added, status,
                period_from AS periodFrom, period_to AS periodTo
           FROM fuel_uploads ORDER BY created_at DESC LIMIT 14`,
      )
      .all<Omit<FuelReport, 'status'> & { status: FuelUploadResult['status'] }>(),
    db
      .prepare(
        `SELECT CASE WHEN unit_id IS NULL THEN 'no_unit' ELSE COALESCE(check_status, 'no_trip') END AS k, COUNT(*) AS n
           FROM fuel_purchases GROUP BY k`,
      )
      .all<{ k: FuelCheck; n: number }>(),
  ])
  const reports: FuelReport[] = uploads.map((u) => ({ ...u, status: u.status === 'failed' ? 'error' : 'ok' }))
  const last = uploads.find((u) => u.status === 'applied')
  const issues = { matched: 0, no_trip_line: 0, far_from_truck: 0, duplicate: 0, no_trip: 0, no_unit: 0 } as Record<FuelCheck, number>
  for (const r of counts.results) issues[r.k] = r.n
  const status: FuelSyncStatus = {
    inbox: null,
    weekly: true,
    lastReportAt: last?.receivedAt ?? null,
    staleDays: last ? Math.floor((Date.now() - Date.parse(last.receivedAt)) / 86_400_000) : 99,
    reports,
    issues,
  }
  return c.json(status)
})

fuelRoutes.post('/fuel/uploads', async (c) => {
  const form = await c.req.formData().catch(() => null)
  if (!form) return c.json({ error: 'Send the file as multipart form data.' }, 422)
  const files = [...form.getAll('files'), ...form.getAll('file')].filter((item): item is File => item instanceof File)
  if (!files.length) return c.json({ error: 'Choose the Petro-Pass file (Excel or CSV).' }, 422)
  if (files.length > 10) return c.json({ error: 'Upload at most 10 files at a time.' }, 422)
  const results: FuelUploadResult[] = []
  for (const file of files) results.push(await importFuelFile(c.env.DB, c.env.FILES, { filename: file.name, bytes: await file.arrayBuffer() }, c.env.SAMSARA_QUEUE))
  return c.json({ files: results })
})

// ------------------------------------------------------------------ the card list

const CARD_SQL = `SELECT k.card, c.note, c.cancelled_on AS cancelledOn, c.unit_id AS unitId, u.unit_number AS unitNumber, u.kind AS unitKind,
         COALESCE(s.n, 0) AS purchases, COALESCE(s.litres, 0) AS litres, COALESCE(s.cad, 0) AS cadMinor, s.lastOn
    FROM (SELECT card FROM fuel_cards UNION SELECT card FROM fuel_purchases) k
    LEFT JOIN fuel_cards c ON c.card = k.card
    LEFT JOIN units u ON u.id = c.unit_id
    LEFT JOIN (SELECT card, COUNT(*) AS n, SUM(CASE WHEN kind IN ('diesel', 'gasoline') THEN litres ELSE 0 END) AS litres,
                      SUM(COALESCE(amount_cad_minor, 0)) AS cad, MAX(local_date) AS lastOn
                 FROM fuel_purchases GROUP BY card) s ON s.card = k.card`

interface CardRow {
  card: string
  note: string | null
  cancelledOn: string | null
  unitId: string | null
  unitNumber: string | null
  unitKind: 'truck' | 'trailer' | null
  purchases: number
  litres: number
  cadMinor: number
  lastOn: string | null
}

const toCard = (r: CardRow): FuelCardRow => ({
  card: r.card,
  note: r.note,
  cancelledOn: r.cancelledOn,
  unit: r.unitId ? { id: r.unitId, unitNumber: r.unitNumber!, kind: r.unitKind! } : null,
  purchases: r.purchases,
  litres: Math.round(r.litres * 10) / 10,
  cadMinor: r.cadMinor,
  lastOn: r.lastOn,
})

/** Active cards first (no truck at the top), cancelled ones last; then by card number. */
fuelRoutes.get('/fuel/cards', async (c) => {
  const { results } = await c.env.DB.prepare(`${CARD_SQL} ORDER BY (c.cancelled_on IS NOT NULL), (c.unit_id IS NOT NULL), k.card`).all<CardRow>()
  return c.json(results.map(toCard))
})

const CardBody = z.object({
  unitId: z.string().min(1).nullable(),
  note: z.string().max(200).nullable().optional(),
  /** A card that changed trucks: its purchases from this day on move to the new truck. */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
})

fuelRoutes.put('/fuel/cards/:card', async (c) => {
  const card = c.req.param('card').trim()
  if (!card || card.length > 24) return c.json({ error: 'That card number is not valid.' }, 422)
  const body = CardBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Pick the truck this card is in.' }, 422)
  const db = c.env.DB
  if (body.data.unitId && !(await db.prepare(`SELECT id FROM units WHERE id = ?`).bind(body.data.unitId).first())) return c.json({ error: 'That truck was not found.' }, 422)
  const before = (await cardRow(db, card))?.unitNumber ?? null
  const updated = await setCardUnit(db, card, body.data.unitId, body.data.note ?? null, body.data.from ?? null, c.env.SAMSARA_QUEUE)
  const row = await db.prepare(`${CARD_SQL} WHERE k.card = ?`).bind(card).first<CardRow>()
  if ((row?.unitNumber ?? null) !== before)
    await db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'fuel_cards', ?, 'unit', ?, ?, ?)`)
      .bind(uuidv7(), card, before, row?.unitNumber ?? null, c.get('user').email + (body.data.from ? ` (from ${body.data.from})` : ''))
      .run()
  return c.json({ ...toCard(row!), updated })
})

/** "0017 " / "00 17" → "0017": the number as printed on the card, leading zeros kept. Null when it isn't one. */
const cleanCard = (raw: string) => {
  const t = raw.replace(/\s+/g, '').toUpperCase()
  return /^[0-9A-Z-]{1,24}$/.test(t) ? t : null
}
const cardRow = (db: D1Database, card: string) => db.prepare(`${CARD_SQL} WHERE k.card = ?`).bind(card).first<CardRow>()

const NewCard = z.object({ card: z.string().max(40), unitId: z.string().min(1).nullable().optional(), note: z.string().max(200).nullable().optional() })

/** Add a card before any file mentions it (or name a card a file already brought in). */
fuelRoutes.post('/fuel/cards', async (c) => {
  const body = NewCard.safeParse(await c.req.json().catch(() => null))
  const card = body.success ? cleanCard(body.data.card) : null
  if (!body.success || !card) return c.json({ error: 'Type the card number as printed on the card, like 0017.' }, 422)
  const db = c.env.DB
  if (await db.prepare(`SELECT 1 AS hit FROM fuel_cards WHERE card = ?`).bind(card).first()) return c.json({ error: `Card ${card} is already on the list.` }, 409)
  const unitId = body.data.unitId ?? null
  if (unitId && !(await db.prepare(`SELECT id FROM units WHERE id = ?`).bind(unitId).first())) return c.json({ error: 'That truck was not found.' }, 422)
  const updated = await setCardUnit(db, card, unitId, body.data.note ?? null, null, c.env.SAMSARA_QUEUE)
  await db
    .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'fuel_cards', ?, 'created', NULL, ?, ?)`)
    .bind(uuidv7(), card, unitId, c.get('user').email)
    .run()
  return c.json({ ...toCard((await cardRow(db, card))!), updated }, 201)
})

/** Delete a card added by mistake. A card with purchases stays (they name it): cancel it instead. */
fuelRoutes.delete('/fuel/cards/:card', async (c) => {
  const card = c.req.param('card').trim()
  const db = c.env.DB
  const row = await cardRow(db, card)
  if (!row) return c.json({ error: 'Card not found.' }, 404)
  if (row.purchases > 0) return c.json({ error: `Card ${card} has ${row.purchases} purchase${row.purchases === 1 ? '' : 's'}, so it can't be deleted. Cancel it instead.`, hasHistory: true }, 409)
  await db.batch([
    db.prepare(`DELETE FROM fuel_cards WHERE card = ?`).bind(card),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'fuel_cards', ?, 'deleted', ?, NULL, ?)`)
      .bind(uuidv7(), card, row.unitNumber, c.get('user').email),
    changeStmt(db, 'fuel'),
  ])
  return c.json({ ok: true })
})

const CancelBody = z.object({ on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })

/** Cancel a lost or replaced card from a date (purchases on or after it are flagged), or reactivate it (`on` null). */
fuelRoutes.post('/fuel/cards/:card/cancel', async (c) => {
  const card = c.req.param('card').trim()
  const body = CancelBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Pick the day the card was cancelled.' }, 422)
  const db = c.env.DB
  if (!(await cardRow(db, card))) return c.json({ error: 'Card not found.' }, 404)
  await db.batch(cancelCardStmts(db, card, body.data.on, c.get('user').email))
  const flagged = body.data.on
    ? ((await db.prepare(`SELECT COUNT(*) AS n FROM fuel_purchases WHERE card = ? AND local_date >= ?`).bind(card, body.data.on).first<{ n: number }>())?.n ?? 0)
    : 0
  return c.json({ ...toCard((await cardRow(db, card))!), flagged })
})

