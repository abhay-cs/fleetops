// Work order extraction: prompt, response validation, and the draft record written from it.
// Field keys match src/modules/work-orders/review.ts so the review screen can show model output next to each field.
import { z } from 'zod'
import { uuidv7 } from '../lib/ids'
import { moneyFor } from '../lib/money'
import { resolvePerformedBy } from '../lib/performedBy'
import { localDay } from '../lib/time'
import { callModel, type ModelCall, type ModelResult } from './openrouter'

export const WORK_ORDER_FIELDS = [
  'legacyNumber',
  'openedOn',
  'units',
  'repairsText',
  'partsUsed',
  'performedByText',
  'invoiceNumber',
  'amount',
  'currency',
  'odometer',
  'safetyDue',
] as const
export type WorkOrderField = (typeof WORK_ORDER_FIELDS)[number]

export type FieldRead = { value: string | null; confidence: number }
export type WorkOrderExtraction = Record<WorkOrderField, FieldRead>

export const SYSTEM_PROMPT = `You read photos of handwritten truck repair work orders for a Canadian trucking fleet and return structured data.
Return ONE JSON object and nothing else. For each field return {"value": string or null, "confidence": number 0 to 1}.
Rules:
- Copy text as written. Never guess or complete missing digits: if a field is blank or unreadable return value null and confidence 0.
- confidence is your honest probability the value is exactly what is written. Smudged or ambiguous handwriting is below 0.6.
- Dates: ISO YYYY-MM-DD. If the year is missing use null, not a guess.
- amount: digits only with a decimal point, no currency symbol.
- currency: "CAD" or "USD" only if the paper states it, otherwise null.
- units: the truck/trailer numbers exactly as written, e.g. "7021, 23, 19" or "R5004".
- odometer: digits only, no units.
- partsUsed: the part numbers or parts written on the sheet, as written, separated by commas, with a quantity when one is
  written (e.g. "10000001 x2, ABC1234, 123.AB4567"). Keep them out of repairsText. null if no parts are written.
Fields: ${WORK_ORDER_FIELDS.join(', ')}.`

export const USER_PROMPT = 'Extract the work order fields from this photo. JSON only.'

/** Validates the model's JSON; anything missing becomes a null/0-confidence read instead of failing the document. */
export function normalizeExtraction(raw: unknown): WorkOrderExtraction {
  const obj = z.record(z.string(), z.unknown()).parse(raw)
  const out = {} as WorkOrderExtraction
  for (const key of WORK_ORDER_FIELDS) {
    const field = obj[key]
    const rec = field && typeof field === 'object' ? (field as { value?: unknown; confidence?: unknown }) : {}
    const v = typeof rec.value === 'string' || typeof rec.value === 'number' ? String(rec.value).trim() : ''
    out[key] = v === '' ? { value: null, confidence: 0 } : { value: v, confidence: readConfidence(rec.confidence) }
  }
  return out
}

/** A bad confidence never discards a good value: percentages are scaled, anything unreadable becomes 0.5 (needs a look). */
export function readConfidence(c: unknown): number {
  if (typeof c !== 'number' || Number.isNaN(c) || c < 0) return 0.5
  if (c <= 1) return c
  return c <= 100 ? c / 100 : 0.5
}

export function parseIsoDate(v: string | null): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v
}

/** "512.40" / "$1,204.5" -> minor units, or null when it isn't a plain amount. */
export function parseAmountMinor(v: string | null): number | null {
  if (!v) return null
  const cleaned = v.replace(/[$,\s]|cad|usd/gi, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null
  const [whole, frac = ''] = cleaned.split('.')
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'))
}

interface UnitRef {
  id: string
  unit_number: string
}

/** "7021, 23, 19" -> units 2021, 2023, 2019 (two-digit tokens reuse the previous four-digit prefix). Mirrors the review screen. */
export async function resolveUnits(db: D1Database, text: string | null): Promise<{ ids: string[]; unresolved: string[] }> {
  if (!text) return { ids: [], unresolved: [] }
  const tokens = text
    .split(/[,\s/]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  const ids: string[] = []
  const unresolved: string[] = []
  let prefix = ''
  const find = async (t: string) =>
    (await db
      .prepare(
        `SELECT id, unit_number FROM units WHERE active_to IS NULL AND lower(unit_number) = ?1
         UNION SELECT u.id, u.unit_number FROM unit_aliases a JOIN units u ON u.id = a.unit_id WHERE a.alias = ?1 AND u.active_to IS NULL`,
      )
      .bind(t)
      .first<UnitRef>()) ?? null
  for (const t of tokens) {
    let u = await find(t)
    if (!u && /^\d{2}$/.test(t) && prefix) u = await find(`${prefix}${t}`)
    if (!u) {
      unresolved.push(t)
      continue
    }
    if (/^\d{4}$/.test(u.unit_number)) prefix = u.unit_number.slice(0, 2)
    ids.push(u.id)
  }
  return { ids: [...new Set(ids)], unresolved }
}

export async function readWorkOrder(
  env: Pick<Env, 'OPENROUTER_API_KEY' | 'EXTRACTION_MODEL'>,
  image: ModelCall['image'],
  fetcher?: typeof fetch,
): Promise<{ extraction: WorkOrderExtraction; result: ModelResult }> {
  const result = await callModel(env, { system: SYSTEM_PROMPT, user: USER_PROMPT, image }, fetcher)
  return { extraction: normalizeExtraction(result.json), result }
}

/**
 * Writes the draft work order for an extracted document. Everything lands as `needs_review`: a person approves it on the
 * review screen, and analytics read approved rows only. Returns the new work order id.
 */
export async function createDraftWorkOrder(db: D1Database, documentId: string, x: WorkOrderExtraction): Promise<string> {
  const id = uuidv7()
  // A date is required so the row lands in a month. The model never invents one; if the sheet is blank we use the
  // Winnipeg day the photo arrived and flag it so a person can overwrite it.
  const writtenOn = parseIsoDate(x.openedOn.value)
  const doc = await db.prepare(`SELECT created_at AS createdAt FROM documents WHERE id = ?`).bind(documentId).first<{ createdAt: string | null }>()
  const photoAt = doc?.createdAt ? Date.parse(doc.createdAt) : NaN
  const photoDay = localDay(Number.isFinite(photoAt) ? photoAt : Date.now())
  const openedOn = writtenOn ?? photoDay
  const amountMinor = parseAmountMinor(x.amount.value)
  const explicitCurrency = x.currency.value === 'CAD' || x.currency.value === 'USD' ? x.currency.value : null
  const currency = amountMinor == null ? null : (explicitCurrency ?? 'CAD')
  const odometer = x.odometer.value && /^\d+$/.test(x.odometer.value.replace(/[,\s]/g, '')) ? Number(x.odometer.value.replace(/[,\s]/g, '')) : null
  const { ids: unitIds, unresolved } = await resolveUnits(db, x.units.value)
  const { vendorId, mechanicId } = await resolvePerformedBy(db, x.performedByText.value)

  const money = await moneyFor(db, amountMinor, currency, explicitCurrency ? 'explicit' : 'assumed', openedOn)

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO work_orders (id, legacy_number, document_id, opened_on, repairs_text, performed_by_text, performed_by_vendor_id, performed_by_mechanic_id,
           invoice_number, odometer, odometer_unit, amount_original_minor, currency_original, currency_source, amount_cad_minor,
           fx_rate_micro, fx_rate_date, fx_provisional, review_status, safety_due, parts_used_text, raw_unit_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needs_review', ?, ?, ?)`,
      )
      .bind(
        id,
        x.legacyNumber.value,
        documentId,
        openedOn,
        x.repairsText.value,
        x.performedByText.value,
        vendorId,
        mechanicId,
        x.invoiceNumber.value,
        odometer,
        odometer == null ? null : 'km',
        money.amountOriginalMinor,
        money.currencyOriginal,
        money.currencySource,
        money.amountCadMinor,
        money.fxRateMicro,
        money.fxRateDate,
        money.fxProvisional ? 1 : 0,
        parseIsoDate(x.safetyDue.value),
        x.partsUsed.value,
        x.units.value,
      ),
    ...unitIds.map((u) => db.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES (?, ?)`).bind(id, u)),
  ]
  const flag = (rule: string, severity: 'info' | 'warning', detail: string, evidence?: Record<string, unknown>) =>
    db
      .prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence) VALUES (?, 'work_orders', ?, ?, ?, ?, ?)`)
      .bind(uuidv7(), id, rule, severity, detail, evidence ? JSON.stringify(evidence) : null)
  if (!writtenOn)
    stmts.push(
      flag(
        'date_missing',
        'warning',
        `No date written on the sheet. ${openedOn} is the day the photo came in; change it if the work was a different day.`,
        { field: 'openedOn', derivedFrom: 'document' },
      ),
    )
  if (unresolved.length) stmts.push(flag('unit_unresolved', 'warning', `Unit not found: ${unresolved.join(', ')}. Pick the unit on the review screen.`))
  if (currency && !explicitCurrency) stmts.push(flag('currency_assumed', 'info', 'The paper does not state a currency; CAD assumed.'))
  if (currency === 'USD' && money.amountCadMinor == null) stmts.push(flag('fx_missing', 'warning', 'No USD/CAD rate synced for this date yet; the CAD amount is empty.'))
  if (x.performedByText.value && !vendorId && !mechanicId)
    stmts.push(flag('unknown_vendor', 'info', `"${x.performedByText.value}" is not on the mechanic list or the vendor list. Pick who did the work, or add them.`))
  await db.batch(stmts)
  return id
}
