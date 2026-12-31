// Trip envelope reader: both photos to the model, the answer validated leniently, then a draft trip for the review
// screen. The prompt, the lenient shape and the sanity checks are shared (shared/tripSheetRead.ts); here is the part that
// needs the database: truck / trailer / driver lookups, dispatch links, odometer continuity, and the one batch that writes it all.
// Nothing is auto-approved and nothing is invented: what the paper says is kept next to what it was matched to, and every
// doubt is a `data_flags` row whose evidence names the review-screen field.
import { combinedConfidence, matchBest, REGIONS, unitForRegion } from '../../shared/match'
import { unresolvedTrailerFlags, type TripExpenseRow, type TripFuelRow, type TripRow, type TripStopRow } from '../../shared/tripModel'
import {
  amountMinor,
  checks,
  expenseKind,
  fuelLines,
  hoist,
  num,
  parseTripRead,
  parseWrittenDate,
  resolveFuelUnit,
  STOP_MARKS,
  TRIP_PROMPT,
  USER,
  type CheckFinding,
  type Read,
  type TripRead,
} from '../../shared/tripSheetRead'
import type { Money, StopMark } from '../../shared/types'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { localDay } from '../lib/time'
import { freeDispatchesFor } from '../trips/autoLink'
import { newTripId, tripLinkStmts, tripSaveStmts } from '../trips/repo'
import type { TripContext } from '../trips/context'
import { callModel, type ModelImage, type ModelResult } from './openrouter'

/** Chosen in the 2026-10 envelope spike (9 real sheets); override with TRIP_EXTRACTION_MODEL. */
export const DEFAULT_TRIP_MODEL = 'anthropic/claude-sonnet-5.5'

/** A previous (or next) trip of the same truck whose odometer is this far from this one's is worth a look. */
export const CONTINUITY_KM = 300

export interface DraftFlag extends CheckFinding {
  evidence?: Record<string, unknown>
}

export async function readTripSheet(
  env: Pick<Env, 'OPENROUTER_API_KEY' | 'EXTRACTION_MODEL' | 'TRIP_EXTRACTION_MODEL'>,
  pages: ModelImage[],
  fetcher?: typeof fetch,
): Promise<{ extraction: TripRead; modelJson: Record<string, unknown>; result: ModelResult }> {
  const result = await callModel(env, { system: TRIP_PROMPT, user: USER, images: pages, model: env.TRIP_EXTRACTION_MODEL || DEFAULT_TRIP_MODEL }, fetcher)
  const asObject = result.json && typeof result.json === 'object' && !Array.isArray(result.json) ? (result.json as Record<string, unknown>) : {}
  // modelJson is kept as the model said it (sides lifted to the top level), per-cell confidences included.
  return { extraction: parseTripRead(result.json), modelJson: hoist(asObject), result }
}

// ------------------------------------------------------------------ building the draft

export interface Draft {
  trip: TripRow
  flags: DraftFlag[]
  /** What the model read at each review-screen path, as text (null: blank). */
  read: Record<string, string | null>
  /** Confidence at each path, after matching against our lists. */
  confidence: Record<string, number>
}

const MARK_ALIASES: Record<string, StopMark> = { mt: 'empty', ld: 'loaded', sw: 'switch', liveload: 'live_load', liveunload: 'live_unload' }
const cleanMark = (m: string): StopMark | null => {
  const k = m.trim().toLowerCase().replace(/[\s-]+/g, '_')
  return (STOP_MARKS as readonly string[]).includes(k) ? (k as StopMark) : (MARK_ALIASES[k.replace(/_/g, '')] ?? null)
}
const NO_MONEY: Money = { amountOriginalMinor: null, currencyOriginal: null, currencySource: null, amountCadMinor: null, fxRateMicro: null, fxRateDate: null, fxProvisional: false }
const fmtKm = (n: number) => Math.round(n).toLocaleString('en-CA')

/**
 * Turns what the model read into the shared `TripRow` plus its flags. Pure: the lookups come in through `ctx`.
 * Truck: a unit number or approved alias only. Trailers: the same, so an unapproved spelling (R5020) stays as written
 * with a flag. Drivers: the closest listed name at 85 % or better, the name as written kept either way.
 */
export function buildDraftTrip(x: TripRead, ctx: TripContext, opts: { documentId: string; today: string; pages: number }): Draft {
  const flags: DraftFlag[] = []
  const read: Record<string, string | null> = {}
  const confidence: Record<string, number> = {}
  const flag = (field: string | null, rule: string, severity: DraftFlag['severity'], detail: string, evidence?: Record<string, unknown>) => flags.push({ field, rule, severity, detail, evidence })
  /** A blank on the paper carries no confidence (it is missing, not uncertain), except a fill-up quantity: a blank there is worth a red mark. */
  const note = (key: string, r: Read, c: number | null = r.confidence) => {
    if (r.value == null && !key.endsWith('.qty')) return
    read[key] = r.value
    confidence[key] = r.value == null ? 0 : (c ?? 0.5)
  }

  // ---- the sheet's own sanity checks (maths in code), minus the date findings: dates are resolved below
  const regionOf = (text: string | null) => {
    const m = matchBest(text, REGIONS, 'code').best
    return m && m.score >= 0.8 ? m.candidate.value : null
  }
  const unitFor = (region: string | null) => unitForRegion(regionOf(region) ?? region)
  const found = checks(x, { unitForRegion: unitFor })
  for (const f of found.findings) if (f.rule !== 'date_missing') flag(f.field, f.rule, f.severity, f.detail)

  // ---- trip numbers
  const tripNumbers = [...new Set(x.tripNumbers.values.map((n) => n.trim()).filter(Boolean))]
  if (tripNumbers.length) {
    read.tripNumbers = tripNumbers.join(', ')
    confidence.tripNumbers = x.tripNumbers.confidence ?? 0.5
  } else flag('tripNumbers', 'missing_value', 'warning', 'No trip number on the sheet.')

  // ---- truck: a unit number or approved alias, never a fuzzy guess
  const truckText = x.truck.value ?? ''
  const truckTokens = truckText.split(/[/,&]+/).map((t) => t.trim()).filter(Boolean)
  const lookup = (text: string, find: (t: string) => string | null) => find(text) ?? find(text.replace(/[\s\-_.#]/g, ''))
  const truckId = truckTokens[0] ? lookup(truckTokens[0], ctx.anyUnitIdByNumber) : null
  const unitId = truckId && ctx.unitKind(truckId) === 'truck' ? truckId : null
  if (!truckTokens.length) flag('unit', 'missing_value', 'warning', 'No truck number on the sheet.')
  else if (!unitId) flag('unit', 'unit_unresolved', 'warning', truckId ? `"${truckTokens[0]}" is a trailer, not a truck. Pick the truck.` : `Truck "${truckTokens[0]}" is not on the truck list. Pick the truck, or ask a manager to approve the spelling.`)
  note('unit', x.truck, (x.truck.confidence ?? 0.5) * (unitId ? 1 : 0.5) * (truckTokens.length > 1 ? 0.6 : 1))

  // ---- dates: two-digit years were read as written. A blank date falls back to the earliest / latest dated line (a
  // warning, so a person confirms it), and with no dated line at all to today, as an error that blocks approval.
  const lineDates = [
    ...fuelLines(x).map((l) => parseWrittenDate(l.row.date.value)),
    ...x.stops.map((s) => parseWrittenDate(s.date.value)),
    ...x.expenses.map((e) => parseWrittenDate(e.date.value)),
  ]
    .filter((d): d is string => !!d)
    .sort()
  const resolveDate = (field: 'startDate' | 'endDate', r: Read, fromLines: string | undefined, label: string) => {
    const written = parseWrittenDate(r.value)
    if (written) {
      note(field, r)
      return written
    }
    if (r.value) read[field] = r.value
    if (fromLines) {
      confidence[field] = 0.6
      flag(field, 'date_missing', 'warning', `The ${label} date on the sheet is blank, has no year, or could not be read; ${fromLines} comes from the ${field === 'startDate' ? 'earliest' : 'latest'} dated line on the envelope. Check it.`, { derivedFrom: 'lines' })
      return fromLines
    }
    confidence[field] = 0
    flag(field, 'date_missing', 'error', `The ${label} date on the sheet is blank or could not be read, and no line on the envelope has a date. Today (${opts.today}) is filled in so you can see it; set the real date before approving.`, { derivedFrom: 'today' })
    return opts.today
  }
  const startDate = resolveDate('startDate', x.startDate, lineDates[0], 'start')
  const endDate = resolveDate('endDate', x.endDate, lineDates.at(-1), 'end')

  // ---- odometer and distance
  const odoStart = num(x.odometerStart.value)
  const odoEnd = num(x.odometerEnd.value)
  note('odometerStartKm', x.odometerStart)
  note('odometerEndKm', x.odometerEnd)
  const personalKm = num(x.personalKm.value)
  note('personalKm', x.personalKm)

  // ---- drivers (one or two; matched to the list, the name as written kept)
  const drivers: TripRow['drivers'] = []
  for (const c of [x.primaryDriver, x.secondaryDriver]) {
    const name = c.value
    if (!name || /^[^a-z]*$/i.test(name)) continue
    // Names have no digits: a number written beside the name (or a surname misread as one) is left out of the match only.
    const { best: m, alternatives } = matchBest(name.replace(/[0-9#]+/g, ' ').replace(/\s+/g, ' ').trim() || name, ctx.driverCandidates(), 'name')
    // Two listed drivers that fit about equally well ("Ravi S" → Ravi Singh / Ravi Sharma) is a question for a person.
    const rival = m && alternatives[0] && alternatives[0].score >= m.score - 0.03 ? alternatives[0] : null
    let id = m && m.score >= 0.85 && !rival ? m.candidate.value : null
    const i = drivers.length
    if (id && drivers.some((d) => d.id === id)) id = null // the same person twice: the second stays as written
    const conf = combinedConfidence(c.confidence ?? 0.5, id ? m!.score : Math.min(m?.score ?? 0, 0.5))
    drivers.push({ id, read: name, confidence: conf })
    note(`drivers.${i}`, c, conf)
    if (!id) flag(i === 0 ? 'drivers.0' : null, 'driver_unresolved', 'warning', `Driver "${name}" is not matched to the driver list${rival ? ` (could be ${m!.candidate.label} or ${rival.candidate.label})` : m ? ` (closest: ${m.candidate.label})` : ''}. Pick the driver, or add them on the Drivers page.`)
  }

  // ---- fuel, reefer, DEF: one list in this order, so "fuel.N" lines up with the review form. Quantity and unit as
  // written; litres are worked out in code when the trip is viewed.
  const fuel: TripFuelRow[] = []
  for (const { kind, index, row } of fuelLines(x)) {
    const k = (f: string) => `fuel.${index}.${f}`
    const region = regionOf(row.region.value)
    const { unit, how } = resolveFuelUnit(row, unitFor)
    const qty = num(row.quantity.value)
    const date = parseWrittenDate(row.date.value) ?? startDate
    fuel.push({
      id: ctx.newId('tfl'),
      kind,
      date,
      at: `${date}T18:00:00.000Z`,
      station: row.station.value ?? '',
      city: row.city.value ?? '',
      region: region ?? (row.region.value ?? '').toUpperCase(),
      qty: qty != null && qty > 0 ? qty : 0,
      qtyUnit: unit,
      lat: 0,
      lon: 0,
    })
    note(k('date'), row.date)
    note(k('station'), row.station)
    note(k('city'), row.city)
    note(k('region'), row.region, combinedConfidence(row.region.confidence ?? 0.5, region ? 1 : 0.7))
    note(k('qty'), row.quantity, qty == null ? 0 : row.quantity.confidence)
    // A unit that was not written is a good guess (the country decides it), not a reading.
    if (how === 'written') note(k('unit'), row.unit)
    else confidence[k('unit')] = how === 'region' ? 0.6 : 0.2
  }

  // ---- stops (a trailer carried down by a ditto line), trailers resolved by number or approved alias only
  const stops: TripStopRow[] = []
  let carried: { text: string; confidence: number | null } | null = null
  for (const [i, st] of x.stops.entries()) {
    const k = (f: string) => `stops.${i}.${f}`
    const t: { text: string; confidence: number | null } | null = st.trailer.value ? { text: st.trailer.value, confidence: st.trailer.confidence } : st.trailerDitto && carried ? { text: carried.text, confidence: (carried.confidence ?? 0.8) * 0.95 } : null
    if (t) carried = t
    const found = t ? lookup(t.text, ctx.unitIdByNumber) : null
    const trailerId = found && ctx.unitKind(found) === 'trailer' ? found : null
    const region = regionOf(st.region.value)
    const marks = [...new Set(st.marks.values.map(cleanMark).filter((m): m is StopMark => !!m))]
    stops.push({
      id: ctx.newId('stp'),
      date: parseWrittenDate(st.date.value) ?? stops.at(-1)?.date ?? startDate,
      city: st.city.value ?? '',
      region: region ?? (st.region.value ?? '').toUpperCase(),
      customer: st.customer.value ?? '',
      trailerId,
      rawTrailerText: t?.text ?? '',
      marks,
    })
    note(k('date'), st.date)
    note(k('city'), st.city)
    note(k('region'), st.region, combinedConfidence(st.region.confidence ?? 0.5, region ? 1 : 0.7))
    note(k('customer'), st.customer)
    if (t) note(k('trailer'), { value: t.text, confidence: t.confidence }, (t.confidence ?? 0.5) * (trailerId ? 1 : 0.5))
    note(k('marks'), { value: marks.join(', ') || null, confidence: st.marks.confidence })
  }

  // ---- expenses: the amount as written (USD wins when both are written), converted to CAD at the day's Bank of Canada rate
  const expenses: TripExpenseRow[] = []
  let lastUnit: string | null = null
  for (const [i, e] of x.expenses.entries()) {
    const k = (f: string) => `expenses.${i}.${f}`
    const unitText: string | null = e.unit.value && !/^[|/\\]+$/.test(e.unit.value) ? e.unit.value : lastUnit // a vertical line = same unit as above
    lastUnit = unitText
    const tokens = (unitText ?? '').split(/[/,&\s]+/).filter(Boolean)
    const ids: (string | null)[] = tokens.map((tok) => lookup(tok, ctx.unitIdByNumber))
    const missing = tokens.filter((_, n) => !ids[n])
    if (missing.length) flag(`expenses.${i}.unit`, 'unit_unresolved', 'warning', `Expense ${i + 1}: ${missing.map((m) => `"${m}"`).join(', ')} ${missing.length > 1 ? 'are' : 'is'} not on the unit list, so ${missing.length > 1 ? 'they get' : 'it gets'} no share of this cost. Fix the unit number.`)
    const date = parseWrittenDate(e.date.value) ?? startDate
    const cad = amountMinor(e.cad.value)
    const usd = amountMinor(e.usd.value)
    if (e.cad.value && cad == null) flag(k('cad'), 'amount_unparsed', 'warning', `Expense ${i + 1}: the CAD amount "${e.cad.value}" could not be read as a number.`)
    if (e.usd.value && usd == null) flag(k('usd'), 'amount_unparsed', 'warning', `Expense ${i + 1}: the USD amount "${e.usd.value}" could not be read as a number.`)
    if (cad == null && usd == null && !e.cad.value && !e.usd.value) flag(k('cad'), 'missing_value', 'warning', `Expense ${i + 1}: no amount written. Enter the CAD or USD amount, or remove the line.`)
    const money = usd != null ? ctx.money(usd, 'USD', date) : cad != null ? ctx.money(cad, 'CAD', date) : NO_MONEY
    if (usd != null && money.amountCadMinor == null) flag(k('usd'), 'fx_missing', 'warning', `Expense ${i + 1}: no USD/CAD rate is synced for ${date} yet, so the CAD amount is empty until it is.`)
    if (!e.date.value) flag(k('date'), 'missing_value', 'info', `Expense ${i + 1}: no date written; the trip's first day is used.`)
    const description = e.description.value ?? ''
    const location = e.location.value ?? ''
    expenses.push({ id: ctx.newId('exp'), date, unitIds: [...new Set(ids.filter((id): id is string => !!id))], rawUnitText: unitText ?? '', description, category: expenseKind(`${description} ${location}`), cadWrittenMinor: cad, usdWrittenMinor: usd, money, location })
    note(k('date'), e.date)
    note(k('unit'), e.unit)
    note(k('description'), e.description)
    note(k('cad'), e.cad)
    note(k('usd'), e.usd)
    note(k('location'), e.location)
  }

  // ---- layovers ("Jan 4-6" or one day)
  const layovers = x.layovers.map((l, i) => {
    const text = l.date.value
    const days = (text?.match(/\d{4}-\d{2}-\d{2}/g) ?? []).sort()
    const from = days[0] ?? parseWrittenDate(text) ?? startDate
    note(`layovers.${i}.date`, l.date)
    note(`layovers.${i}.location`, l.location)
    return { id: ctx.newId('lay'), from, to: days.at(-1) ?? from, location: l.location.value ?? '' }
  })

  if (x.notes) flag(null, 'reader_note', 'info', x.notes)
  if (opts.pages < 2) flag(null, 'missing_value', 'warning', 'Only one side of the envelope was received. The stops, trailers and expenses (the back) may be missing.')

  const trip: TripRow = {
    id: newTripId(),
    tripNumbers,
    unitId,
    rawUnitText: truckText,
    drivers,
    startDate,
    endDate,
    startAt: `${startDate}T13:00:00.000Z`,
    endAt: `${endDate}T23:00:00.000Z`,
    odometerStartKm: odoStart == null ? null : Math.round(odoStart),
    odometerEndKm: odoEnd == null ? null : Math.round(odoEnd),
    personalKm: personalKm == null ? 0 : Math.max(0, Math.round(personalKm)),
    rateMinorPerMile: null,
    dispatchIds: [],
    fuel,
    stops,
    expenses,
    layovers,
    samsaraKm: null,
    reviewStatus: 'needs_review',
    documentId: opts.documentId,
  }
  // The same flag the review screen raises when a stop's trailer is edited, so a later save settles it the same way.
  for (const f of unresolvedTrailerFlags(trip)) flag(f.field, 'trailer_unresolved', 'warning', f.detail)
  return { trip, flags, read, confidence }
}

// ------------------------------------------------------------------ lookups that need the database

/** The same truck's neighbours in time: this trip's odometer must carry on from the one before and into the one after. */
async function continuityFlags(db: D1Database, t: TripRow): Promise<DraftFlag[]> {
  if (!t.unitId) return []
  const out: DraftFlag[] = []
  const label = `(SELECT n.number FROM trip_numbers n WHERE n.trip_id = t.id ORDER BY n.position LIMIT 1)`
  if (t.odometerStartKm != null) {
    const prev = await db
      .prepare(
        `SELECT t.id, t.odometer_end_km AS km, t.end_date AS day, ${label} AS number FROM trips t LEFT JOIN documents d ON d.id = t.document_id
          WHERE t.unit_id = ? AND t.id <> ? AND t.odometer_end_km IS NOT NULL AND t.end_date <= ? AND COALESCE(d.status, '') <> 'rejected'
          ORDER BY t.end_date DESC, t.end_at DESC LIMIT 1`,
      )
      .bind(t.unitId, t.id, t.startDate)
      .first<{ id: string; km: number; day: string; number: string | null }>()
    const gap = prev ? t.odometerStartKm - prev.km : 0
    if (prev && Math.abs(gap) > CONTINUITY_KM)
      out.push({
        field: 'odometerStartKm',
        rule: gap < 0 ? 'odometer_regression' : 'odometer_gap',
        severity: 'warning',
        detail: `This truck's previous trip${prev.number ? ` (${prev.number})` : ''} ended at ${fmtKm(prev.km)} km on ${prev.day}; this one starts at ${fmtKm(t.odometerStartKm)} km (${gap > 0 ? '+' : '−'}${fmtKm(Math.abs(gap))} km). A digit may be misread${gap > 0 ? ', or a trip sheet is missing' : ''}.`,
        evidence: { previousTripId: prev.id, previousEndKm: prev.km, gapKm: gap },
      })
  }
  if (t.odometerEndKm != null) {
    const next = await db
      .prepare(
        `SELECT t.id, t.odometer_start_km AS km, t.start_date AS day, ${label} AS number FROM trips t LEFT JOIN documents d ON d.id = t.document_id
          WHERE t.unit_id = ? AND t.id <> ? AND t.odometer_start_km IS NOT NULL AND t.start_date >= ? AND COALESCE(d.status, '') <> 'rejected'
          ORDER BY t.start_date ASC, t.start_at ASC LIMIT 1`,
      )
      .bind(t.unitId, t.id, t.endDate)
      .first<{ id: string; km: number; day: string; number: string | null }>()
    const gap = next ? next.km - t.odometerEndKm : 0
    if (next && Math.abs(gap) > CONTINUITY_KM)
      out.push({
        field: 'odometerEndKm',
        rule: gap < 0 ? 'odometer_regression' : 'odometer_gap',
        severity: 'warning',
        detail: `This truck's next trip${next.number ? ` (${next.number})` : ''} starts at ${fmtKm(next.km)} km on ${next.day}; this one ends at ${fmtKm(t.odometerEndKm)} km (${gap > 0 ? '+' : '−'}${fmtKm(Math.abs(gap))} km). A digit may be misread${gap > 0 ? ', or a trip sheet is missing' : ''}.`,
        evidence: { nextTripId: next.id, nextStartKm: next.km, gapKm: gap },
      })
  }
  return out
}

// ------------------------------------------------------------------ writing it

export interface TripRecord {
  /** The model that answered (as OpenRouter reports it) and what the call cost in US dollars. */
  model: string
  costUsd: number | null
  /** The model's JSON as it said it (see readTripSheet): kept unedited in extractions.raw_output. */
  modelJson: unknown
  /** How many photos were read (1 or 2). */
  pages: number
}

/**
 * Writes the draft trip for a read envelope in ONE batch: the trip and its lists, the dispatches carried by its trip
 * numbers, the flags, the extraction (immutable model output + what was read per screen path + confidence) and the
 * document going to `needs_review`. Either all of it lands or none. Returns the trip id.
 */
export async function createDraftTrip(db: D1Database, documentId: string, extraction: TripRead, ctx: TripContext, record: TripRecord): Promise<{ tripId: string; flags: number; linked: number }> {
  const draft = buildDraftTrip(extraction, ctx, { documentId, today: localDay(Date.now()), pages: record.pages })
  const { trip } = draft
  const flags = [...draft.flags, ...(await continuityFlags(db, trip))]
  const linkIds = (await freeDispatchesFor(db, trip.tripNumbers)).map((d) => d.id)

  const flagStmts = flags.map((f) =>
    db
      .prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence) VALUES (?, 'trips', ?, ?, ?, ?, ?)`)
      .bind(uuidv7(), trip.id, f.rule, f.severity, f.detail, JSON.stringify({ field: f.field, ...f.evidence })),
  )
  const rest = [
    db
      .prepare(`INSERT INTO extractions (id, document_id, model, raw_output, field_confidence, cost_micro) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(uuidv7(), documentId, record.model, JSON.stringify({ model: record.modelJson, read: draft.read }), JSON.stringify(draft.confidence), record.costUsd == null ? null : Math.round(record.costUsd * 1_000_000)),
    db.prepare(`UPDATE documents SET status = 'needs_review' WHERE id = ?`).bind(documentId),
    changeStmt(db, 'documents', documentId),
    changeStmt(db, 'trips', trip.id),
    changeStmt(db, 'flags', trip.id),
  ]
  const write = (links: string[]) => [...tripSaveStmts(db, trip), ...(links.length ? [...tripLinkStmts(db, trip.id, links, 'trip_number'), changeStmt(db, 'dispatch')] : []), ...flagStmts, ...rest]
  let linked = linkIds.length
  try {
    await db.batch(write(linkIds))
  } catch (err) {
    // Another envelope took that dispatch a moment ago (a dispatch is on one envelope only): the batch rolled back, so
    // write the trip without the link and let the reviewer pick the load.
    if (!linkIds.length || !/UNIQUE/i.test(String(err)) || !/trip_dispatches/i.test(String(err))) throw err
    linked = 0
    await db.batch(write([]))
  }
  return { tripId: trip.id, flags: flags.length, linked }
}
