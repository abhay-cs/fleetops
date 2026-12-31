// Reading a trip envelope: the prompt, the lenient shape of what the model returns, and the sanity checks done in code.
// Pure. The Worker (worker/extraction/tripSheet.ts) and the spike scripts (scripts/trip-spike*.ts, run by plain node)
// both import this file, so it takes no relative runtime imports. Arithmetic (gallons, km, miles) is code, never the model.
import { z } from 'zod'

export const SYSTEM = `You read photos of a Canadian trucking company's paper TRIP ENVELOPE (two photos: front and back).
Return ONE JSON object, nothing else. Copy what is written; never invent or complete digits. Blank or unreadable -> null.
Every scalar is {"value": ..., "confidence": 0..1}; confidence is your honest probability the value is exactly what is written.

FRONT side (has "TRIP ENVELOPE" and TRIP NUMBER at the top):
- tripNumbers: array of strings as written (e.g. ["1644","1663","1675"])
- primaryDriver, secondaryDriver, truck (unit number as written)
- startDate, endDate: ISO YYYY-MM-DD. Drivers write "Jan 02.25" = 2025-01-02 (two-digit year after the day). If no year, null.
- odometerStart, odometerEnd, totalKm, tripKm, personalKm: digits only (ignore "km")
- fuel: rows of the "Fuel Receipts" table, and any fuel line written just above or below it. Each row:
  {"date": "YYYY-MM-DD" or null, "station": "TA", "city": "Grand Forks", "region": "ND", "quantity": "120.50", "unit": "gal"|"L"|null, "confidence": 0..1, "note": short text if something is odd}
  unit comes from the small L/Gal column or a letter after the number (G = gal, L = L). Use the trip's year for row dates.
- reefer: the "REFER FUEL" table, same row shape.
- def: the "Diesel Exhaust Fluid" table, same row shape.
- provinceKm: only filled cells of the province/state km grid, as {"MB": "123"}; usually empty.

BACK side (stops table, expenses):
- stops: rows of the DATE / CITY / CUSTOMER / TRAILER # table:
  {"date", "city", "region", "customer", "trailer": as written or null, "trailerDitto": true if a vertical line or ditto mark carries the trailer down from the row above,
   "flags": subset of ["empty","loaded","border","live_load","live_unload","hook","drop","switch"] for ticked columns (MT=empty, LD=loaded, SW=switch), "confidence"}
- expenses: "Maintenance, Expenses & Cash Advance" rows: {"date", "unit": as written (a vertical line = same as above), "description", "cad": "70.53" or null, "usd": "50.80" or null, "location", "confidence"}
- layovers: [{"date", "location"}]
- envelopeContents: ticked items among bill_of_lading, customs_document, scale_ticket, tolls_border, fuel_receipt

Also: "frontImage": 1 or 2 (which photo is the front), "notes": anything a reviewer should know (crossed-out values, writing outside tables, unclear units).`

/** Appended in production: the review screen colours every cell by its own confidence, so every row field gets one. */
export const CELL_CONFIDENCE = `IMPORTANT: in fuel, reefer, def, stops, expenses and layovers rows, give EVERY field as {"value": ..., "confidence": 0..1}
(for stops, "flags" is {"value": [...], "confidence": ...}; "trailerDitto" stays a plain boolean). Keep tripNumbers a plain
array of strings and add "tripNumbersConfidence": 0..1 beside it. Never wrap "frontImage" or "notes".`

/** What the Worker sends as the system message. */
export const TRIP_PROMPT = `${SYSTEM}\n\n${CELL_CONFIDENCE}`

export const USER = 'Photo 1 and photo 2 are the two sides of one trip envelope. Extract it. JSON only.'

// ------------------------------------------------------------------ reading what came back

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Models sometimes nest the sides under `front` / `back`; lift them to the top level. */
export function hoist(raw: Record<string, unknown>): Record<string, unknown> {
  return isRecord(raw.front) ? { ...raw, ...raw.front, ...(isRecord(raw.back) ? raw.back : {}) } : raw
}

/** Shape differences between models (sides nested, row cells wrapped as {value, confidence}) flattened to bare values. Spike scoring. */
export function normalize(raw: Record<string, unknown>): Record<string, unknown> {
  let x = hoist(raw)
  const unwrap = (row: unknown) => {
    if (!isRecord(row)) return row
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(row)) out[k] = isRecord(v) && 'value' in v ? v.value : v
    return out
  }
  for (const k of ['fuel', 'reefer', 'def', 'stops', 'expenses', 'layovers']) if (Array.isArray(x[k])) x = { ...x, [k]: (x[k] as unknown[]).map(unwrap) }
  return x
}

/** A confidence from the model: percentages are scaled, junk becomes 0.5 (needs a look), absent stays null. */
export function readConfidence(c: unknown): number | null {
  if (c === undefined || c === null) return null
  if (typeof c !== 'number' || Number.isNaN(c) || c < 0) return 0.5
  if (c <= 1) return c
  return c <= 100 ? c / 100 : 0.5
}

function scalarText(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim()
    return t === '' || /^(null|n\/a|none|-+)$/i.test(t) ? null : t
  }
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : null
}

/** What the model read in one place, as text, and how sure it was. A blank has confidence 0. */
export interface Read {
  value: string | null
  confidence: number | null
}

/** A cell the model wrapped as {value, confidence}, or a bare value (then the row's confidence stands in). */
export function readCell(c: unknown, rowConfidence: number | null = null): Read {
  if (isRecord(c) && 'value' in c) {
    const value = scalarText(c.value)
    return { value, confidence: value == null ? 0 : c.confidence === undefined ? rowConfidence : readConfidence(c.confidence) }
  }
  const value = scalarText(c)
  return { value, confidence: value == null ? 0 : rowConfidence }
}

export interface FuelLineRead {
  date: Read
  station: Read
  city: Read
  region: Read
  quantity: Read
  unit: Read
  note: string | null
}
export interface StopRead {
  date: Read
  city: Read
  region: Read
  customer: Read
  trailer: Read
  trailerDitto: boolean
  marks: { values: string[]; confidence: number | null }
}
export interface ExpenseRead {
  date: Read
  unit: Read
  description: Read
  cad: Read
  usd: Read
  location: Read
}
export interface LayoverRead {
  date: Read
  location: Read
}

export interface TripRead {
  tripNumbers: { values: string[]; confidence: number | null }
  primaryDriver: Read
  secondaryDriver: Read
  truck: Read
  startDate: Read
  endDate: Read
  odometerStart: Read
  odometerEnd: Read
  totalKm: Read
  tripKm: Read
  personalKm: Read
  fuel: FuelLineRead[]
  reefer: FuelLineRead[]
  def: FuelLineRead[]
  stops: StopRead[]
  expenses: ExpenseRead[]
  layovers: LayoverRead[]
  envelopeContents: string[]
  notes: string | null
  /** Which photo the model took for the front (1 or 2), when it said. */
  frontImage: 1 | 2 | null
}

const cell = z.unknown().transform((v) => readCell(v))

const textList = (v: unknown): string[] => {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;]+/) : []
  return items.map((i) => scalarText(isRecord(i) && 'value' in i ? i.value : i)).filter((x): x is string => !!x)
}

const tripNumbers = z.unknown().transform((v) => {
  // ["1644", "1663"], "1644, 1663", or [{value, confidence}]; the beside-it confidence is read at the top level.
  const cells = Array.isArray(v) ? v.filter((i) => isRecord(i) && 'confidence' in i).map((i) => readConfidence((i as Record<string, unknown>).confidence)) : []
  const known = cells.filter((c): c is number => c != null)
  return { values: textList(v), confidence: known.length ? Math.min(...known) : null }
})

const rows = <T>(parse: (r: Record<string, unknown>) => T, blank: (t: T) => boolean) =>
  z.unknown().transform((v) => (Array.isArray(v) ? v.filter(isRecord).map(parse).filter((t) => !blank(t)) : []))
const allBlank = (...reads: Read[]) => reads.every((r) => r.value == null)

const fuelLine = (r: Record<string, unknown>): FuelLineRead => {
  const c = readConfidence(r.confidence)
  return { date: readCell(r.date, c), station: readCell(r.station, c), city: readCell(r.city, c), region: readCell(r.region, c), quantity: readCell(r.quantity ?? r.qty, c), unit: readCell(r.unit, c), note: scalarText(r.note) }
}
const stopRow = (r: Record<string, unknown>): StopRead => {
  const c = readConfidence(r.confidence)
  const marks = r.flags ?? r.marks
  const wrapped = isRecord(marks) && 'value' in marks
  return {
    date: readCell(r.date, c),
    city: readCell(r.city, c),
    region: readCell(r.region, c),
    customer: readCell(r.customer, c),
    trailer: readCell(r.trailer, c),
    trailerDitto: r.trailerDitto === true || r.trailerDitto === 'true',
    marks: { values: textList(wrapped ? marks.value : marks), confidence: wrapped ? readConfidence(marks.confidence) : c },
  }
}
const expenseRow = (r: Record<string, unknown>): ExpenseRead => {
  const c = readConfidence(r.confidence)
  return { date: readCell(r.date, c), unit: readCell(r.unit, c), description: readCell(r.description, c), cad: readCell(r.cad, c), usd: readCell(r.usd, c), location: readCell(r.location, c) }
}
const layoverRow = (r: Record<string, unknown>): LayoverRead => {
  const c = readConfidence(r.confidence)
  return { date: readCell(r.date, c), location: readCell(r.location, c) }
}

// One tiny schema per field, applied to whatever the model put there (zod 4 treats a missing object key as invalid, so
// the object itself is a plain record and each field parses its own value, `undefined` included).
const fields = {
  tripNumbers,
  tripNumbersConfidence: z.unknown().transform(readConfidence),
  primaryDriver: cell,
  secondaryDriver: cell,
  truck: cell,
  startDate: cell,
  endDate: cell,
  odometerStart: cell,
  odometerEnd: cell,
  totalKm: cell,
  tripKm: cell,
  personalKm: cell,
  fuel: rows(fuelLine, (l) => allBlank(l.date, l.station, l.city, l.quantity)),
  reefer: rows(fuelLine, (l) => allBlank(l.date, l.station, l.city, l.quantity)),
  def: rows(fuelLine, (l) => allBlank(l.date, l.station, l.city, l.quantity)),
  stops: rows(stopRow, (s) => allBlank(s.date, s.city, s.customer, s.trailer) && !s.trailerDitto),
  expenses: rows(expenseRow, (e) => allBlank(e.date, e.description, e.cad, e.usd, e.location)),
  layovers: rows(layoverRow, (l) => allBlank(l.date, l.location)),
  envelopeContents: z.unknown().transform(textList),
  notes: z.unknown().transform((v) => (Array.isArray(v) ? textList(v).join(' ') || null : scalarText(v))),
  frontImage: z.unknown().transform((v): 1 | 2 | null => (v === 1 || v === '1' ? 1 : v === 2 || v === '2' ? 2 : null)),
}
const schema = z.record(z.string(), z.unknown()).transform((o) => ({
  tripNumbers: fields.tripNumbers.parse(o.tripNumbers),
  tripNumbersConfidence: fields.tripNumbersConfidence.parse(o.tripNumbersConfidence),
  primaryDriver: fields.primaryDriver.parse(o.primaryDriver),
  secondaryDriver: fields.secondaryDriver.parse(o.secondaryDriver),
  truck: fields.truck.parse(o.truck),
  startDate: fields.startDate.parse(o.startDate),
  endDate: fields.endDate.parse(o.endDate),
  odometerStart: fields.odometerStart.parse(o.odometerStart),
  odometerEnd: fields.odometerEnd.parse(o.odometerEnd),
  totalKm: fields.totalKm.parse(o.totalKm),
  tripKm: fields.tripKm.parse(o.tripKm),
  personalKm: fields.personalKm.parse(o.personalKm),
  fuel: fields.fuel.parse(o.fuel),
  reefer: fields.reefer.parse(o.reefer),
  def: fields.def.parse(o.def),
  stops: fields.stops.parse(o.stops),
  expenses: fields.expenses.parse(o.expenses),
  layovers: fields.layovers.parse(o.layovers),
  envelopeContents: fields.envelopeContents.parse(o.envelopeContents),
  notes: fields.notes.parse(o.notes),
  frontImage: fields.frontImage.parse(o.frontImage),
}))

/** Lenient: any JSON in, a complete TripRead out. A missing or malformed field is a blank read (value null, confidence 0). */
export function parseTripRead(raw: unknown): TripRead {
  const out = schema.parse(hoist(isRecord(raw) ? raw : {}))
  const { tripNumbersConfidence, ...read } = out
  // A confidence beside the list wins over per-item ones; absent entirely stays null.
  return { ...read, tripNumbers: { values: read.tripNumbers.values, confidence: tripNumbersConfidence ?? read.tripNumbers.confidence } }
}

// ------------------------------------------------------------------ plain-text parsing (code, not the model)

/** Digits from "1,234,560 km" / "$70.53" / "120.50 G"; null when it is not a plain number. */
export function num(v: unknown): number | null {
  if (v == null) return null
  const s = String(v).replace(/[,\s$]|km|[lg]$|gal$/gi, '')
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null
  return Number(s)
}

/** "70.53" / "$1,204.5" → minor units, or null when it is not a plain amount. */
export function amountMinor(v: string | null): number | null {
  if (!v) return null
  const cleaned = v.replace(/[$,\s]|cad|usd/gi, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null
  const [whole, frac = ''] = cleaned.split('.')
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'))
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y))

function validIso(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null
}

/**
 * A date as written to ISO. Accepts ISO, "Jan 02.25" (two-digit year after the day), "2 Jan 2025", "02/01/2025" when the
 * order is not ambiguous. No year, or an ambiguous day/month → null (never guessed).
 */
export function parseWrittenDate(v: string | null | undefined): string | null {
  const s = v?.trim()
  if (!s) return null
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/.exec(s)
  if (m) return validIso(Number(m[1]), Number(m[2]), Number(m[3]))
  m = /^([a-z]{3,9})\.?\s*(\d{1,2})(?:st|nd|rd|th)?[\s.,\-/']*(\d{4}|\d{2})$/i.exec(s)
  if (m) {
    const mo = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase())
    return mo < 0 ? null : validIso(fullYear(m[3]!), mo + 1, Number(m[2]))
  }
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s.\-/]*([a-z]{3,9})\.?[\s.,\-/']*(\d{4}|\d{2})$/i.exec(s)
  if (m) {
    const mo = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase())
    return mo < 0 ? null : validIso(fullYear(m[3]!), mo + 1, Number(m[1]))
  }
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/.exec(s)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    if (a > 12 && b <= 12) return validIso(fullYear(m[3]!), b, a)
    if (b > 12 && a <= 12) return validIso(fullYear(m[3]!), a, b)
    return null
  }
  return null
}

/** 'gal' / 'L' from what the sheet wrote beside the quantity ("G", "Gal", "US gal", "L", "ltr"); null when not written. */
export function litreUnit(v: string | null): 'gal' | 'L' | null {
  const t = v?.trim().toLowerCase()
  if (!t) return null
  if (t.startsWith('g')) return 'gal'
  if (t.startsWith('l')) return 'L'
  return null
}

export type ExpenseKind = 'border' | 'toll' | 'scale' | 'other'
/** The kind of an expense from its description / location (the reviewer can change it). */
export const expenseKind = (t: string): ExpenseKind =>
  /border|entry|customs|crossing/i.test(t) ? 'border' : /toll|bridge|plaza|express|a-?30|turnpike/i.test(t) ? 'toll' : /scale/i.test(t) ? 'scale' : 'other'

export const STOP_MARKS = ['empty', 'loaded', 'border', 'live_load', 'live_unload', 'hook', 'drop', 'switch'] as const

// ------------------------------------------------------------------ maths and checks in code, never in the model

// Same values as shared/units.ts. Repeated here only because node scripts cannot resolve its extensionless imports.
const LITRES_PER_US_GALLON = 3.785411784
const KM_PER_MILE = 1.609344

export interface CheckFinding {
  /** The review screen path ("odometerEndKm", "fuel.2.qty", "stops.0.trailer"), or null for the whole sheet. */
  field: string | null
  rule: string
  severity: 'info' | 'warning' | 'error'
  detail: string
}

export interface CheckOptions {
  /** Litres or gallons for a province/state (shared/match.ts unitForRegion); lets a missing unit be inferred instead of assumed. */
  unitForRegion?: (region: string | null) => 'L' | 'gal' | null
}

export interface FuelLineView {
  kind: 'diesel' | 'reefer' | 'def'
  /** Index in the review form's fuel list: diesel lines, then reefer, then DEF. */
  index: number
  row: FuelLineRead
}

/** The fuel lines in the order the review form lists them (diesel, reefer, DEF). */
export function fuelLines(x: Pick<TripRead, 'fuel' | 'reefer' | 'def'>): FuelLineView[] {
  const out: FuelLineView[] = []
  for (const [kind, list] of [['diesel', x.fuel], ['reefer', x.reefer], ['def', x.def]] as const) for (const row of list) out.push({ kind, index: out.length, row })
  return out
}

/** The unit of a fuel quantity: what the sheet wrote, else litres in Canada and gallons in the States, else litres (flagged). */
export function resolveFuelUnit(row: Pick<FuelLineRead, 'unit' | 'region'>, unitForRegion?: CheckOptions['unitForRegion']): { unit: 'L' | 'gal'; how: 'written' | 'region' | 'assumed' } {
  const written = litreUnit(row.unit.value)
  if (written) return { unit: written, how: 'written' }
  const inferred = unitForRegion?.(row.region.value?.trim().toUpperCase() ?? null) ?? null
  return inferred ? { unit: inferred, how: 'region' } : { unit: 'L', how: 'assumed' }
}

export function checks(x: TripRead, opts: CheckOptions = {}) {
  const findings: CheckFinding[] = []
  const add = (field: string | null, rule: string, severity: CheckFinding['severity'], detail: string) => findings.push({ field, rule, severity, detail })

  const start = num(x.odometerStart.value)
  const end = num(x.odometerEnd.value)
  const km = start != null && end != null ? end - start : null
  if (start == null) add('odometerStartKm', 'missing_value', 'warning', 'Odometer start is blank or unreadable on the sheet.')
  if (end == null) add('odometerEndKm', 'missing_value', 'warning', 'Odometer end is blank or unreadable on the sheet.')
  if (km != null && km <= 0) add('odometerEndKm', 'odometer_regression', 'error', `Odometer end ${end} is not after start ${start}.`)
  else if (km != null && km > 15000) add('km', 'implausible_distance', 'warning', `${km.toLocaleString('en-CA')} km for one envelope looks like a misread digit.`)

  const s = parseWrittenDate(x.startDate.value)
  const e = parseWrittenDate(x.endDate.value)
  if (!s) add('startDate', 'date_missing', 'warning', 'The start date is blank, has no year, or could not be read.')
  if (!e) add('endDate', 'date_missing', 'warning', 'The end date is blank, has no year, or could not be read.')
  if (s && e && e < s) add('endDate', 'date_out_of_sequence', 'error', `End date ${e} is before start date ${s}.`)

  const truckTokens = (x.truck.value ?? '').split(/[/,&]+/).map((t) => t.trim()).filter(Boolean)
  if (truckTokens.length > 1) add('unit', 'truck_swap', 'warning', `Two trucks written (${x.truck.value}). Pick the truck for this envelope; the second truck's trips need their own record.`)

  const totals = { diesel: 0, reefer: 0, def: 0 }
  for (const { kind, index, row } of fuelLines(x)) {
    const label = kind === 'diesel' ? 'Fuel' : kind === 'reefer' ? 'Reefer' : 'DEF'
    const where = `${label} line ${index + 1}${row.station.value ? ` (${row.station.value})` : ''}`
    const q = num(row.quantity.value)
    if (q == null || q <= 0) {
      add(`fuel.${index}.qty`, 'missing_value', 'error', `${where}: no quantity written, or it could not be read.`)
      continue
    }
    if (q < 1) add(`fuel.${index}.qty`, 'implausible_quantity', 'warning', `${where}: ${q} is a very small quantity. Check the digits, or remove the line if it is not a real fill.`)
    const { unit, how } = resolveFuelUnit(row, opts.unitForRegion)
    if (how === 'region') add(`fuel.${index}.unit`, 'fuel_unit_inferred', 'info', `${where}: L/gal not written; ${unit === 'gal' ? 'US gallons' : 'litres'} assumed from the province/state.`)
    else if (how === 'assumed') add(`fuel.${index}.unit`, 'fuel_unit_inferred', 'warning', `${where}: L/gal not written and the province/state is unknown; litres assumed.`)
    const d = parseWrittenDate(row.date.value)
    if (!d) add(`fuel.${index}.date`, 'missing_value', 'warning', `${where}: no readable date; the trip's first day is used.`)
    else if (s && e && (d < s || d > e)) add(`fuel.${index}.date`, 'fuel_date_outside_trip', 'warning', `${where} is dated ${d}, outside the trip ${s} to ${e}.`)
    totals[kind] += unit === 'gal' ? q * LITRES_PER_US_GALLON : q
  }
  const round1 = (n: number) => Math.round(n * 10) / 10
  const fuelL = round1(totals.diesel)
  if (km && km > 0 && fuelL && km / fuelL < 1.5) add('km', 'implausible_efficiency', 'warning', `${(km / fuelL).toFixed(2)} km/L is implausibly low (fleet target ~3). A fuel quantity may be misread.`)
  if (km && km > 0 && fuelL && km / fuelL > 6) add('km', 'implausible_efficiency', 'warning', `${(km / fuelL).toFixed(2)} km/L is implausibly high. Are fuel lines missing?`)

  let trailer: string | null = null
  const trailers = new Set<string>()
  for (const st of x.stops) {
    if (st.trailer.value) trailer = st.trailer.value
    if ((st.trailer.value || st.trailerDitto) && trailer) trailers.add(trailer)
  }

  return {
    km,
    miles: km == null ? null : Math.round((km / KM_PER_MILE) * 10) / 10,
    fuelL,
    reeferL: round1(totals.reefer),
    defL: round1(totals.def),
    kmPerL: km && fuelL ? Math.round((km / fuelL) * 100) / 100 : null,
    trailers: [...trailers],
    findings,
    /** The findings as plain sentences (spike output). */
    issues: findings.map((f) => f.detail),
  }
}
