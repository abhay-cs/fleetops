// Trip envelopes: what a trip is, how its view is derived (km, miles, earnings, legs, driver pay, fuel and cost per unit)
// and how a person's edit changes it. Pure: the Worker (D1) feeds it plain rows and a `TripWorld` that answers the
// lookups, and the tests feed it hand-made ones. All arithmetic in
// code: litres from the quantity written (gal → L), miles from odometer km, earnings = the linked dispatches' prices (a
// typed rate × miles only when no dispatch is linked), legs per load (tripLink.ts), totals summed from rows, never stored.
import { isoDate, parseIsoDate } from './format'
import { matchBest, type Candidate } from './match'
import { buildLegs, loadsRevenue, toLoad, tripDriverPay } from './tripLink'
import type {
  Dispatch,
  ExpenseCategory,
  FleetMilesSplit, FleetMonthly,
  FleetMonthRow,
  FuelKind,
  Money,
  MilesSplit, MonthlyAmounts,
  MonthlyTripRow,
  ReviewStatus,
  SamsaraCheckStatus,
  StopMark,
  Trip,
  TripDriver,
  TripEdit,
  TripLayover,
  TripLoad,
  UnitKind,
  UnitMonthlyReport,
  UnitMonthlySeries,
  UnitMonthPoint,
  UnitRef,
} from './types'
import { kmToMiles, toLitres, type VolumeUnit } from './units'
import { ValidationError } from './validation'

// ------------------------------------------------------------------ rows

export interface TripFuelRow {
  id: string
  kind: FuelKind
  date: string
  /** Purchase time (ISO), used for the Samsara checks and matching to Petro-Pass. */
  at: string
  station: string
  city: string
  region: string
  qty: number
  qtyUnit: VolumeUnit
  /** Station coordinates, for the location check (0 when unknown). */
  lat: number
  lon: number
}

export interface TripStopRow {
  id: string
  date: string
  city: string
  region: string
  customer: string
  trailerId: string | null
  rawTrailerText: string
  marks: StopMark[]
}

export interface TripExpenseRow {
  id: string
  date: string
  unitIds: string[]
  rawUnitText: string
  description: string
  category: ExpenseCategory
  cadWrittenMinor: number | null
  usdWrittenMinor: number | null
  money: Money
  location: string
}

export interface TripRow {
  id: string
  tripNumbers: string[]
  unitId: string | null
  rawUnitText: string
  /** One or two drivers; `id` null when the written name matches nobody on the list. */
  drivers: { id: string | null; read: string | null; confidence: number | null }[]
  startDate: string
  endDate: string
  /** Departure / arrival moments for the Samsara checks. */
  startAt: string
  endAt: string
  odometerStartKm: number | null
  odometerEndKm: number | null
  personalKm: number
  /** Fallback only: a rate per mile typed at review when no dispatch is linked. */
  rateMinorPerMile: number | null
  /** Dispatches (loads) carried on this envelope, linked by trip number or confirmed at review. */
  dispatchIds: string[]
  fuel: TripFuelRow[]
  stops: TripStopRow[]
  expenses: TripExpenseRow[]
  layovers: TripLayover[]
  /** Samsara distance for the trip window (null: no data). */
  samsaraKm: number | null
  reviewStatus: ReviewStatus
  documentId: string | null
}

/** A Petro-Pass purchase as the trip numbers need it. */
export interface TripPurchase {
  id: string
  /** Purchase time, ISO. */
  at: string
  product: FuelKind
  litres: number
  cadMinor: number
  /** Reefer fuel is charged to the trailer attached at the time (null: work it out from the stops). */
  trailerId: string | null
}

/** Everything a trip's view needs from outside the trip itself. */
export interface TripWorld {
  hasUnit(id: string): boolean
  unitRef(id: string): UnitRef
  driver(id: string): { id: string; name: string; payPerMileMinor: number | null } | undefined
  /** The dispatches linked to a trip (loads). `links` maps a dispatch to the envelope it is on, when the caller has it. */
  dispatchViews(ids: string[], links?: Map<string, TripRow>): Dispatch[]
  /** Purchases attached to this trip (duplicates already left out). */
  purchasesFor(tripId: string): TripPurchase[]
  /** The purchase matched to one of the envelope's fuel lines. */
  purchaseIdForLine(lineId: string): string | null
  openFlags(recordId: string): number
  /** An open Samsara-based flag on this trip (odometer, distance). */
  samsaraFlagged(tripId: string): boolean
}

export const SAMSARA_RULES = ['odometer_digit_error', 'odometer_mismatch_samsara', 'odometer_in_miles', 'odometer_date_mismatch', 'trip_distance_mismatch']

const round = (n: number) => Math.round(n)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

// ------------------------------------------------------------------ derived values

export const tripKm = (t: TripRow) => (t.odometerStartKm != null && t.odometerEndKm != null ? t.odometerEndKm - t.odometerStartKm : null)

export function tripMiles(t: TripRow) {
  const km = tripKm(t)
  return km == null ? null : kmToMiles(Math.max(0, km - t.personalKm))
}

/** Dispatch id → the envelope it is on. */
export function linkIndexOf(trips: readonly TripRow[]): Map<string, TripRow> {
  const m = new Map<string, TripRow>()
  for (const t of trips) for (const id of t.dispatchIds) m.set(id, t)
  return m
}

export const loadsOf = (t: TripRow, world: TripWorld, links?: Map<string, TripRow>): TripLoad[] => world.dispatchViews(t.dispatchIds, links).map((d) => toLoad(d, t.tripNumbers))

/** Earnings: the linked dispatches' prices; a rate typed at review × miles only when no dispatch is linked. */
export function tripEarnings(t: TripRow, loads: TripLoad[]): number | null {
  if (t.dispatchIds.length) return loadsRevenue(loads)
  const miles = tripMiles(t)
  return t.rateMinorPerMile == null || miles == null ? null : round(miles * t.rateMinorPerMile)
}

/** The truck's share of each expense (several units written: split evenly, remainder to the first). */
function truckExpenses(t: TripRow) {
  const out: { date: string; category: ExpenseCategory; cadMinor: number }[] = []
  for (const e of t.expenses) {
    const ids = e.unitIds.length ? e.unitIds : t.unitId ? [t.unitId] : []
    const at = t.unitId ? ids.indexOf(t.unitId) : -1
    if (at < 0) continue
    const total = e.money.amountCadMinor ?? 0
    const share = Math.floor(total / ids.length)
    out.push({ date: e.date, category: e.category, cadMinor: share + (at === 0 ? total - share * ids.length : 0) })
  }
  return out
}

/** The first driver's per-mile rate from the driver list (pays the empty miles); null when they have none. */
const emptyRateOf = (t: TripRow, world: TripWorld) => {
  const id = t.drivers[0]?.id
  return id ? world.driver(id)?.payPerMileMinor ?? null : null
}

/** The trailer attached on a date: the latest stop on or before it that names one, else the first named. */
export function trailerOn(t: Pick<TripRow, 'stops'>, date: string): string | null {
  let id: string | null = null
  for (const s of t.stops) if (s.date <= date && s.trailerId) id = s.trailerId
  return id ?? t.stops.find((s) => s.trailerId)?.trailerId ?? null
}

/** Legs for an envelope: one per linked dispatch plus the empty miles, with fuel, costs and driver pay per leg. */
export function legsOf(t: TripRow, loads: TripLoad[], world: TripWorld) {
  return buildLegs({
    odometerMiles: tripMiles(t),
    loads: loads.map((l) => ({ dispatchId: l.dispatchId, number: l.number, customer: l.customer.name, from: l.from, to: l.to, pickupOn: l.pickupOn, deliveryOn: l.deliveryOn, plannedMiles: l.plannedMiles, revenueCadMinor: l.rate.amountCadMinor, driverPayCadMinor: l.driverPay?.totalMinor ?? null, deadRun: l.deadRun })),
    purchases: world.purchasesFor(t.id).map((p) => ({ date: p.at.slice(0, 10), product: p.product, litres: p.litres, cadMinor: p.cadMinor })),
    expenses: truckExpenses(t),
    emptyRateMinor: emptyRateOf(t, world),
  })
}

type Share = { fuelCadMinor: number; reeferCadMinor: number; reeferL: number; tollsCadMinor: number; otherCadMinor: number }

/** What a trip costs each unit on it: diesel + DEF and the truck's expense share to the truck; reefer fuel to the
 * trailer that was attached; expenses written for several units split evenly (remainder to the first). */
export function tripAllocation(t: TripRow, world: TripWorld) {
  const out = new Map<string, Share>()
  const slot = (id: string) => {
    if (!out.has(id)) out.set(id, { fuelCadMinor: 0, reeferCadMinor: 0, reeferL: 0, tollsCadMinor: 0, otherCadMinor: 0 })
    return out.get(id)!
  }
  for (const p of world.purchasesFor(t.id)) {
    if (p.product === 'reefer') {
      const trailer = p.trailerId ?? trailerOn(t, p.at.slice(0, 10))
      if (trailer) {
        slot(trailer).reeferCadMinor += p.cadMinor
        slot(trailer).reeferL += p.litres
      }
    } else if (t.unitId) slot(t.unitId).fuelCadMinor += p.cadMinor
  }
  for (const e of t.expenses) {
    const ids = e.unitIds.length ? e.unitIds : t.unitId ? [t.unitId] : []
    const total = e.money.amountCadMinor ?? 0
    const share = Math.floor(total / Math.max(1, ids.length))
    ids.forEach((id, i) => {
      const amount = share + (i === 0 ? total - share * ids.length : 0)
      if (e.category === 'other') slot(id).otherCadMinor += amount
      else slot(id).tollsCadMinor += amount
    })
  }
  return out
}

export function samsaraCheck(t: TripRow, world: TripWorld): Trip['samsara'] {
  const km = tripKm(t)
  if (t.samsaraKm == null) return { status: 'no_data', samsaraKm: null, detail: 'No Samsara data for this truck in the trip window.' }
  const flagged = world.samsaraFlagged(t.id)
  const off = km == null ? null : Math.abs(km - t.samsaraKm)
  const ok = !flagged && off != null && off <= Math.max(50, t.samsaraKm * 0.03)
  return {
    status: ok ? 'match' : 'mismatch',
    samsaraKm: t.samsaraKm,
    detail: ok ? `Sheet ${km?.toLocaleString('en-CA')} km · Samsara ${Math.round(t.samsaraKm).toLocaleString('en-CA')} km` : km == null ? 'Odometer missing on the sheet.' : `Sheet ${km.toLocaleString('en-CA')} km, Samsara ${Math.round(t.samsaraKm).toLocaleString('en-CA')} km.`,
  }
}

export const trailersOf = (t: TripRow, world: TripWorld) => [...new Set(t.stops.map((s) => s.trailerId).filter((x): x is string => !!x))].map((id) => world.unitRef(id))

export function tripDrivers(t: TripRow, world: TripWorld): TripDriver[] {
  return t.drivers.map((x) => {
    const d = x.id ? world.driver(x.id) : null
    return { id: d?.id ?? null, name: d?.name ?? x.read ?? '', read: x.read, confidence: x.confidence }
  })
}

export function toTrip(t: TripRow, world: TripWorld, links?: Map<string, TripRow>): Trip {
  const litresOf = (k: FuelKind) => sum(t.fuel.filter((f) => f.kind === k).map((f) => toLitres(f.qty, f.qtyUnit)))
  const km = tripKm(t)
  const diesel = litresOf('diesel')
  const alloc = tripAllocation(t, world)
  const truck = t.unitId ? alloc.get(t.unitId) : undefined
  const loads = loadsOf(t, world, links)
  const { legs, note } = legsOf(t, loads, world)
  return {
    id: t.id,
    tripNumbers: t.tripNumbers,
    unit: t.unitId ? world.unitRef(t.unitId) : null,
    rawUnitText: t.rawUnitText,
    drivers: tripDrivers(t, world),
    startDate: t.startDate,
    endDate: t.endDate,
    odometerStartKm: t.odometerStartKm,
    odometerEndKm: t.odometerEndKm,
    km,
    personalKm: t.personalKm,
    miles: tripMiles(t),
    rateMinorPerMile: t.rateMinorPerMile,
    loads,
    legs,
    legsNote: note,
    earningsCadMinor: tripEarnings(t, loads),
    driverPay: tripDriverPay(legs, loads, t.drivers.length, emptyRateOf(t, world)),
    fuel: t.fuel.map((f) => ({ id: f.id, kind: f.kind, date: f.date, station: f.station, city: f.city, region: f.region, qty: f.qty, qtyUnit: f.qtyUnit, litres: Math.round(toLitres(f.qty, f.qtyUnit) * 100) / 100, purchaseId: world.purchaseIdForLine(f.id) })),
    stops: t.stops.map((s) => ({ id: s.id, date: s.date, city: s.city, region: s.region, customer: s.customer, trailer: s.trailerId ? world.unitRef(s.trailerId) : null, rawTrailerText: s.rawTrailerText, marks: s.marks })),
    expenses: t.expenses.map((e) => ({ id: e.id, date: e.date, units: e.unitIds.map((id) => world.unitRef(id)), rawUnitText: e.rawUnitText, description: e.description, category: e.category, cadWrittenMinor: e.cadWrittenMinor, usdWrittenMinor: e.usdWrittenMinor, money: e.money, location: e.location })),
    layovers: t.layovers,
    trailers: trailersOf(t, world),
    totals: {
      dieselL: Math.round(diesel * 100) / 100,
      reeferL: Math.round(litresOf('reefer') * 100) / 100,
      defL: Math.round(litresOf('def') * 100) / 100,
      fuelCadMinor: truck?.fuelCadMinor ?? 0,
      tollsCadMinor: truck?.tollsCadMinor ?? 0,
      otherCadMinor: truck?.otherCadMinor ?? 0,
      kmPerL: km != null && km > 0 && diesel > 0 ? km / diesel : null,
    },
    samsara: samsaraCheck(t, world),
    reviewStatus: t.reviewStatus,
    documentId: t.documentId,
    openFlags: world.openFlags(t.id),
  }
}

export function tripLabel(t: Pick<TripRow, 'tripNumbers' | 'rawUnitText' | 'unitId'>, unitNumber: string | undefined): string {
  const unit = t.unitId ? unitNumber : t.rawUnitText
  return `Trip ${t.tripNumbers[0] ?? '—'}${t.tripNumbers.length > 1 ? ` +${t.tripNumbers.length - 1}` : ''} · ${unit ?? '?'}`
}

export const unitOnTrip = (t: TripRow, unitId: string) => t.unitId === unitId || t.stops.some((s) => s.trailerId === unitId)

export interface TripScope {
  from: string
  to: string
  unit?: string | null
  kind: 'all' | UnitKind
}

export const inRangeDate = (d: string | null | undefined, r: { from: string; to: string }) => !!d && d >= r.from && d <= r.to

export function tripMatchesScope(t: TripRow, f: Pick<TripScope, 'unit' | 'kind'>) {
  if (f.unit) return unitOnTrip(t, f.unit)
  if (f.kind === 'trailer') return t.stops.some((s) => s.trailerId)
  return true
}

/** Approved trips in range (by end date), plus everything still waiting for review. */
export function tripsInScope(trips: readonly TripRow[], f: TripScope): TripRow[] {
  return trips
    .filter((t) => (inRangeDate(t.endDate, f) || t.reviewStatus !== 'approved') && tripMatchesScope(t, f))
    .sort((a, b) => b.endDate.localeCompare(a.endDate) || b.startAt.localeCompare(a.startAt))
}

// ------------------------------------------------------------------ edits (validation and changes to the row; the caller persists and logs)

export function parseNumber(v: string | null, label: string): number | null {
  if (v == null || !v.trim()) return null
  const n = Number(v.replace(/[,\s$]/g, ''))
  if (!Number.isFinite(n)) throw new ValidationError(`${label}: "${v}" is not a number.`)
  return n
}
export const toMinor = (v: string | null, label: string) => {
  const n = parseNumber(v, label)
  return n == null ? null : Math.round(n * 100)
}
export const isoOr = (v: unknown, label: string) => {
  const s = String(v ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ValidationError(`${label}: use a date like 2026-08-23.`)
  return s
}

export const FIELD_LABELS: Record<string, string> = {
  tripNumbers: 'Trip numbers',
  unit: 'Truck',
  startDate: 'Start date',
  endDate: 'End date',
  odometerStartKm: 'Odometer start',
  odometerEndKm: 'Odometer end',
  personalKm: 'Personal km',
  rateMinorPerMile: 'Rate per mile',
}

/** What an edit needs from outside: the unit list, the driver list, the day's exchange rate and new ids. */
export interface EditContext {
  /** An active unit by number or approved alias, or null. */
  unitIdByNumber(text: string): string | null
  unitKind(id: string): UnitKind | undefined
  unitNumber(id: string): string | undefined
  driverCandidates(): Candidate[]
  /** An amount converted to CAD at the Bank of Canada rate of that day, frozen. */
  money(amountMinor: number, currency: 'CAD' | 'USD', date: string): Money
  newId(prefix: string): string
}

export function headerValue(t: TripRow, field: string, ctx: Pick<EditContext, 'unitNumber'>): string {
  switch (field) {
    case 'tripNumbers':
      return t.tripNumbers.join(', ')
    case 'unit':
      return t.unitId ? ctx.unitNumber(t.unitId) ?? t.rawUnitText : t.rawUnitText
    case 'rateMinorPerMile':
      return t.rateMinorPerMile == null ? '' : (t.rateMinorPerMile / 100).toFixed(2)
    default:
      return String((t as unknown as Record<string, unknown>)[field] ?? '')
  }
}

/** Change one header field on the row. Throws a ValidationError a person can fix. */
export function applyTripHeader(t: TripRow, field: string, value: string | null, ctx: EditContext): void {
  switch (field) {
    case 'tripNumbers':
      t.tripNumbers = (value ?? '').split(/[,/\s]+/).map((x) => x.trim()).filter(Boolean)
      return
    case 'unit': {
      const unitId = value ? ctx.unitIdByNumber(value) : null
      if (value && !unitId) throw new ValidationError(`Unknown truck "${value}".`)
      if (unitId && ctx.unitKind(unitId) !== 'truck') throw new ValidationError(`${value} is a trailer. Trailers go on the stops.`)
      t.unitId = unitId
      t.rawUnitText = value ?? ''
      return
    }
    case 'startDate':
    case 'endDate':
      t[field] = isoOr(value, FIELD_LABELS[field]!)
      if (t.endDate < t.startDate) throw new ValidationError('End date is before the start date.')
      return
    case 'odometerStartKm':
    case 'odometerEndKm':
    case 'personalKm': {
      const n = parseNumber(value, FIELD_LABELS[field]!)
      if (field === 'personalKm') t.personalKm = Math.max(0, n ?? 0)
      else t[field] = n == null ? null : Math.round(n)
      return
    }
    case 'rateMinorPerMile':
      t.rateMinorPerMile = toMinor(value, 'Rate per mile')
      return
    default:
      throw new ValidationError(`Field "${field}" can't be edited.`)
  }
}

type Lines = Record<string, unknown>[]
export type TripSection = Exclude<Extract<TripEdit, { section: string }>['section'], 'loads'>

/** Replace one list on the row (drivers, fuel, stops, expenses, layovers). Throws a ValidationError a person can fix. */
export function applyTripSection(t: TripRow, section: TripSection, lines: unknown[], ctx: EditContext): void {
  const rows = lines as Lines
  switch (section) {
    case 'drivers': {
      // Team trips have two drivers. Each name is matched to the driver list (best guess); no match keeps the name.
      const names = rows.map((l) => String(l.name ?? '').trim()).filter(Boolean)
      if (names.length > 2) throw new ValidationError('A trip sheet has at most two drivers.')
      const candidates = ctx.driverCandidates()
      t.drivers = names.map((name, i) => {
        const prev = t.drivers[i]
        const exact = candidates.find((c) => c.label.toLowerCase() === name.toLowerCase())
        const m = exact ? { candidate: exact, score: 1 } : matchBest(name, candidates, 'name').best
        // A person typed or picked this name: their choice is the confidence, not the model's.
        return { id: m && m.score >= 0.85 ? m.candidate.value : null, read: prev?.read ?? null, confidence: null }
      })
      if (new Set(t.drivers.map((d) => d.id).filter(Boolean)).size < t.drivers.filter((d) => d.id).length) throw new ValidationError('The same driver is listed twice.')
      return
    }
    case 'fuel':
      t.fuel = rows.map((l, i): TripFuelRow => {
        const prev = t.fuel.find((x) => x.id === l.id)
        const qty = parseNumber(String(l.qty ?? ''), `Fuel line ${i + 1} quantity`)
        if (qty == null || qty <= 0) throw new ValidationError(`Fuel line ${i + 1}: enter a quantity.`)
        const unit = l.qtyUnit === 'gal' ? 'gal' : 'L'
        const kind = (['diesel', 'reefer', 'def'] as const).find((k) => k === l.kind) ?? 'diesel'
        const date = isoOr(l.date, `Fuel line ${i + 1} date`)
        return { id: prev?.id ?? ctx.newId('tfl'), kind, date, at: prev?.date === date ? prev.at : `${date}T18:00:00.000Z`, station: String(l.station ?? ''), city: String(l.city ?? ''), region: String(l.region ?? '').toUpperCase(), qty, qtyUnit: unit as VolumeUnit, lat: prev?.lat ?? 0, lon: prev?.lon ?? 0 }
      })
      return
    case 'stops':
      t.stops = rows.map((l, i): TripStopRow => {
        const raw = String(l.rawTrailerText ?? '').trim()
        const trailerId = raw ? ctx.unitIdByNumber(raw) : null
        if (trailerId && ctx.unitKind(trailerId) !== 'trailer') throw new ValidationError(`Stop ${i + 1}: ${raw} is a truck, not a trailer.`)
        const marks = Array.isArray(l.marks) ? (l.marks as StopMark[]) : []
        return { id: String(l.id ?? ctx.newId('stp')), date: isoOr(l.date, `Stop ${i + 1} date`), city: String(l.city ?? ''), region: String(l.region ?? '').toUpperCase(), customer: String(l.customer ?? ''), trailerId, rawTrailerText: raw, marks }
      })
      return
    case 'expenses':
      t.expenses = rows.map((l, i): TripExpenseRow => {
        const usd = toMinor(String(l.usdWrittenMinor ?? ''), `Expense ${i + 1} USD`)
        const cad = toMinor(String(l.cadWrittenMinor ?? ''), `Expense ${i + 1} CAD`)
        if (usd == null && cad == null) throw new ValidationError(`Expense ${i + 1}: enter a CAD or USD amount.`)
        const date = isoOr(l.date, `Expense ${i + 1} date`)
        const raw = String(l.rawUnitText ?? '')
        const unitIds = raw.split(/[/,\s]+/).map((x) => ctx.unitIdByNumber(x)).filter((x): x is string => !!x)
        const category = (['border', 'toll', 'scale', 'other'] as ExpenseCategory[]).find((c) => c === l.category) ?? 'other'
        // A USD amount on the sheet is the original; the driver's CAD figure is only a cross-check (BoC rate wins).
        const money = usd != null ? ctx.money(usd, 'USD', date) : ctx.money(cad!, 'CAD', date)
        return { id: String(l.id ?? ctx.newId('exp')), date, unitIds, rawUnitText: raw, description: String(l.description ?? ''), category, cadWrittenMinor: cad, usdWrittenMinor: usd, money, location: String(l.location ?? '') }
      })
      return
    case 'layovers':
      t.layovers = rows.map((l, i) => ({ id: String(l.id ?? ctx.newId('lay')), from: isoOr(l.from, `Layover ${i + 1} from`), to: isoOr(l.to, `Layover ${i + 1} to`), location: String(l.location ?? '') }))
      return
  }
}

/** One open flag per stop whose trailer number is not on the fleet list (shown on the stop's trailer cell). */
export function unresolvedTrailerFlags(t: TripRow): { field: string; detail: string }[] {
  const out: { field: string; detail: string }[] = []
  t.stops.forEach((s, i) => {
    if (!s.trailerId && s.rawTrailerText) out.push({ field: `stops.${i}.trailer`, detail: `"${s.rawTrailerText}" is not on the trailer list. Pick the trailer, or ask a manager to approve it as an alias.` })
  })
  return out
}

/** Why a trip cannot be approved yet, or null. `blockingErrors` is how many open error flags it has. */
export function approvalProblem(t: TripRow, label: string, blockingErrors: number): string | null {
  if (blockingErrors) return `${label} has ${blockingErrors} open error flag(s). Fix or dismiss them first.`
  if (!t.unitId) return `${label} has no truck. Pick the truck first.`
  // Odometer is optional: approve fills blanks from Samsara when possible; km/miles stay blank when still missing.
  if (!t.dispatchIds.length && t.rateMinorPerMile == null) return `${label} has no load. Link its dispatch (or, if there is none, enter a rate per mile) so earnings can be calculated.`
  return null
}

// ------------------------------------------------------------------ monthly report

export interface TieOut {
  numbersWithoutDispatch: { number: string; tripId: string }[]
  dispatchesWithoutEnvelope: { id: string; number: string; customer: { name: string }; pickupOn: string; unit: { id: string } | null }[]
}

/** Beyond a trip's own world: the rest of what the monthly report adds up. */
export interface MonthlyWorld extends TripWorld {
  today: string
  trips(): readonly TripRow[]
  /** Active units (for the fleet report). */
  activeUnits(): { id: string; kind: UnitKind }[]
  /** Approved, filled POs (and approved work orders with no PO) as cost rows. */
  approvedSpendRows(range: { from: string; to: string }): { unitId: string | null; date: string; cadMinor: number }[]
  workOrderCount(unitId: string, range: { from: string; to: string }): number
  purchaseOrderCount(unitId: string, range: { from: string; to: string }): number
  tieOut(range: { from: string; to: string }): TieOut
}

const monthOf = (d: string) => d.slice(0, 7)
const monthRange = (ym: string) => {
  const d = parseIsoDate(`${ym}-01`)
  return { from: `${ym}-01`, to: isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
}
const zeroAmounts = (): MonthlyAmounts => ({ km: 0, miles: 0, earningsCadMinor: 0, fuelL: 0, defL: 0, reeferL: 0, fuelCadMinor: 0, tollsCadMinor: 0, otherCadMinor: 0, driverPayCadMinor: 0 })
const addAmounts = (a: MonthlyAmounts, b: MonthlyAmounts): MonthlyAmounts => {
  const out = { ...a }
  for (const k of Object.keys(out) as (keyof MonthlyAmounts)[]) out[k] += b[k]
  return out
}
const perMileOf = (minor: number, miles: number) => (miles > 0 ? minor / miles : null)

const noMiles = (): MilesSplit => ({ miles: 0, loaded: 0, dead: 0, otherEmpty: 0, notLinked: 0, sheets: 0, noOdometer: 0 })

/** One truck's (or several trucks') miles, loaded vs dead, over these trip sheets. Pass approved ones only. */
export function milesSplit(trips: readonly TripRow[], world: TripWorld): MilesSplit {
  const out = noMiles()
  for (const t of trips) {
    const trip = toTrip(t, world)
    if (trip.miles == null) {
      out.noOdometer += 1
      continue
    }
    const miles = Math.round(trip.miles)
    const loaded = Math.min(miles, sum(trip.legs.filter((l) => l.kind === 'loaded').map((l) => l.miles)))
    const dead = Math.min(miles - loaded, sum(trip.legs.flatMap((l) => l.runs).map((r) => r.miles)))
    const rest = miles - loaded - dead
    out.sheets += 1
    out.miles += miles
    out.loaded += loaded
    out.dead += dead
    // A trip number with no load linked was probably hauled loaded: its miles are not called empty.
    if (!trip.loads.length || t.tripNumbers.length > trip.loads.length) out.notLinked += rest
    else out.otherEmpty += rest
  }
  return out
}

/** Empty miles (dead + other) as a share of the miles whose loads are known; null when there are none. */
export function emptyShare(s: MilesSplit): number | null {
  const known = s.miles - s.notLinked
  return known > 0 ? (s.dead + s.otherEmpty) / known : null
}

/** Loaded vs dead miles per truck for sheets that ended in the range, emptiest truck first. */
export function fleetMilesSplit(world: MonthlyWorld, from: string, to: string, unitId: string | null): FleetMilesSplit {
  const byTruck = new Map<string, TripRow[]>()
  for (const t of world.trips())
    if (t.reviewStatus === 'approved' && t.unitId && (!unitId || t.unitId === unitId) && t.endDate >= from && t.endDate <= to) byTruck.set(t.unitId, [...(byTruck.get(t.unitId) ?? []), t])
  const rows = [...byTruck].map(([id, trips]) => ({ unit: world.unitRef(id), ...milesSplit(trips, world) }))
  rows.sort((a, b) => (emptyShare(b) ?? -1) - (emptyShare(a) ?? -1) || a.unit.unitNumber.localeCompare(b.unit.unitNumber, undefined, { numeric: true }))
  const total = noMiles()
  for (const r of rows) for (const k of Object.keys(total) as (keyof MilesSplit)[]) total[k] += r[k]
  return { from, to, rows, total }
}

/** One report row: what this trip contributes to this unit (the truck, or a trailer it pulled). */
function rowFor(t: TripRow, unitId: string, world: TripWorld): MonthlyTripRow {
  const trip = toTrip(t, world)
  const isTruck = t.unitId === unitId
  const share = tripAllocation(t, world).get(unitId) ?? { fuelCadMinor: 0, reeferCadMinor: 0, reeferL: 0, tollsCadMinor: 0, otherCadMinor: 0 }
  return {
    tripId: t.id,
    documentId: t.documentId,
    startDate: t.startDate,
    endDate: t.endDate,
    tripNumbers: t.tripNumbers,
    startKm: t.odometerStartKm,
    endKm: t.odometerEndKm,
    truck: isTruck ? null : t.unitId ? world.unitRef(t.unitId) : null,
    km: trip.km ?? 0,
    miles: trip.miles ?? 0,
    earningsCadMinor: isTruck ? trip.earningsCadMinor ?? 0 : 0,
    fuelL: isTruck ? trip.totals.dieselL : 0,
    defL: isTruck ? trip.totals.defL : 0,
    reeferL: isTruck ? trip.totals.reeferL : share.reeferL,
    fuelCadMinor: isTruck ? share.fuelCadMinor : share.reeferCadMinor,
    tollsCadMinor: share.tollsCadMinor,
    otherCadMinor: share.otherCadMinor,
    // Driver pay belongs to the truck's run (trailers pulled carry none).
    driverPayCadMinor: isTruck ? trip.driverPay.totalCadMinor ?? 0 : 0,
    samsara: trip.samsara.status as SamsaraCheckStatus,
    reviewStatus: t.reviewStatus,
    openFlags: trip.openFlags,
  }
}

/** The last complete month (what the office reviews), falling back to the newest month with data. */
function defaultMonth(months: string[], today: string): string {
  const d = parseIsoDate(today)
  const previous = isoDate(new Date(d.getFullYear(), d.getMonth() - 1, 1)).slice(0, 7)
  return months.includes(previous) ? previous : months[0] ?? monthOf(today)
}

function monthsFor(world: MonthlyWorld, unitId: string): string[] {
  const set = new Set<string>()
  for (const t of world.trips()) if (unitOnTrip(t, unitId)) set.add(monthOf(t.endDate))
  for (const r of world.approvedSpendRows({ from: '0000-01-01', to: '9999-12-31' })) if (r.unitId === unitId) set.add(monthOf(r.date))
  set.add(monthOf(world.today))
  return [...set].sort().reverse().slice(0, 18)
}

function unitTieOut(world: MonthlyWorld, unitId: string, range: { from: string; to: string }): UnitMonthlyReport['tieOut'] {
  const tie = world.tieOut(range)
  const trips = world.trips()
  return {
    numbersWithoutDispatch: tie.numbersWithoutDispatch.filter((x) => trips.find((t) => t.id === x.tripId)?.unitId === unitId).map(({ number, tripId }) => ({ number, tripId })),
    dispatchesWithoutEnvelope: tie.dispatchesWithoutEnvelope.filter((d) => d.unit?.id === unitId).map((d) => ({ id: d.id, number: d.number, customer: d.customer.name, pickupOn: d.pickupOn })),
  }
}

export function unitMonthlyReport(world: MonthlyWorld, unitId: string, month: string | null): UnitMonthlyReport | null {
  if (!world.hasUnit(unitId)) return null
  const months = monthsFor(world, unitId)
  const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : defaultMonth(months, world.today)
  const inMonth = world.trips().filter((t) => monthOf(t.endDate) === ym && unitOnTrip(t, unitId))
  const approved = inMonth.filter((t) => t.reviewStatus === 'approved').sort((a, b) => a.startAt.localeCompare(b.startAt))
  const rows = approved.map((t) => rowFor(t, unitId, world))
  const totals = rows.reduce<MonthlyAmounts>((acc, r) => addAmounts(acc, r), zeroAmounts())
  const range = monthRange(ym)
  const repairs = sum(world.approvedSpendRows(range).filter((r) => r.unitId === unitId).map((r) => r.cadMinor))
  // Driver pay: each load's pay from its dispatch + empty miles at the driver's rate.
  const costTotal = totals.fuelCadMinor + repairs + totals.tollsCadMinor + totals.otherCadMinor + totals.driverPayCadMinor
  const isTruck = world.unitRef(unitId).kind === 'truck'
  const samsaraKm = isTruck ? sum(approved.map((t) => t.samsaraKm ?? 0)) || null : null
  return {
    unit: world.unitRef(unitId),
    month: ym,
    months,
    rows,
    excludedTrips: inMonth.length - approved.length,
    totals: { ...totals, earningsPerMileMinor: perMileOf(totals.earningsCadMinor, totals.miles), fuelPerMileMinor: perMileOf(totals.fuelCadMinor, totals.miles), kmPerL: totals.fuelL > 0 && totals.km > 0 ? totals.km / totals.fuelL : null },
    costs: { fuelCadMinor: totals.fuelCadMinor, repairsCadMinor: repairs, tollsCadMinor: totals.tollsCadMinor, otherCadMinor: totals.otherCadMinor, driverPayCadMinor: totals.driverPayCadMinor, totalCadMinor: costTotal, workOrders: world.workOrderCount(unitId, range), purchaseOrders: world.purchaseOrderCount(unitId, range) },
    marginCadMinor: isTruck ? totals.earningsCadMinor - costTotal : null,
    // Distance from Samsara where we have it (more complete than paper), else the sheets.
    costPerKmMinor: (samsaraKm ?? totals.km) > 0 ? costTotal / (samsaraKm ?? totals.km) : null,
    samsaraKm,
    milesSplit: isTruck ? milesSplit(approved, world) : null,
    tieOut: isTruck ? unitTieOut(world, unitId, range) : null,
  }
}

/**
 * Month by month for the unit page's cards: the same sums as the monthly report (approved trips by end date, approved
 * spend by date), one point per month the range touches, each cut to the days inside the range.
 */
export function unitMonthlySeries(world: MonthlyWorld, unitId: string, from: string, to: string): UnitMonthlySeries | null {
  if (!world.hasUnit(unitId) || from > to) return null
  const isTruck = world.unitRef(unitId).kind === 'truck'
  const trips = world.trips().filter((t) => t.reviewStatus === 'approved' && unitOnTrip(t, unitId))
  const points: UnitMonthPoint[] = []
  for (let ym = monthOf(from); ym <= monthOf(to) && points.length < 36; ym = monthOf(isoDate(new Date(parseIsoDate(`${ym}-01`).getFullYear(), parseIsoDate(`${ym}-01`).getMonth() + 1, 1)))) {
    const whole = monthRange(ym)
    const window = { from: from > whole.from ? from : whole.from, to: to < whole.to ? to : whole.to }
    const rows = trips.filter((t) => t.endDate >= window.from && t.endDate <= window.to).map((t) => rowFor(t, unitId, world))
    const totals = rows.reduce<MonthlyAmounts>((acc, r) => addAmounts(acc, r), zeroAmounts())
    const repairs = sum(world.approvedSpendRows(window).filter((r) => r.unitId === unitId).map((r) => r.cadMinor))
    const cost = totals.fuelCadMinor + repairs + totals.tollsCadMinor + totals.otherCadMinor + totals.driverPayCadMinor
    const samsaraKm = isTruck ? sum(trips.filter((t) => t.endDate >= window.from && t.endDate <= window.to).map((t) => t.samsaraKm ?? 0)) || null : null
    points.push({
      ...totals,
      month: ym,
      partial: window.from !== whole.from || window.to !== whole.to || whole.to >= world.today,
      trips: rows.length,
      repairsCadMinor: repairs,
      totalCostCadMinor: cost,
      marginCadMinor: isTruck ? totals.earningsCadMinor - cost : null,
      samsaraKm,
    })
  }
  return { from, to, points }
}

export function fleetMonthly(world: MonthlyWorld, month: string | null, kind: 'all' | UnitKind): FleetMonthly {
  const months = [...new Set(world.trips().map((t) => monthOf(t.endDate)))].sort().reverse()
  const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : defaultMonth(months, world.today)
  const rows: FleetMonthRow[] = []
  for (const u of world.activeUnits().filter((x) => kind === 'all' || x.kind === kind)) {
    const r = unitMonthlyReport(world, u.id, ym)
    if (!r) continue
    if (!r.rows.length && !r.costs.repairsCadMinor) continue
    rows.push({
      unit: r.unit,
      trips: r.rows.length,
      ...(({ earningsPerMileMinor, fuelPerMileMinor, kmPerL, ...rest }) => rest)(r.totals),
      earningsPerMileMinor: r.totals.earningsPerMileMinor,
      fuelPerMileMinor: r.totals.fuelPerMileMinor,
      kmPerL: r.totals.kmPerL,
      repairsCadMinor: r.costs.repairsCadMinor,
      totalCostCadMinor: r.costs.totalCadMinor,
      marginCadMinor: r.marginCadMinor,
      costPerKmMinor: r.costPerKmMinor,
    })
  }
  return { month: ym, months, rows: rows.sort((a, b) => (a.unit.kind === b.unit.kind ? a.unit.unitNumber.localeCompare(b.unit.unitNumber, undefined, { numeric: true }) : a.unit.kind === 'truck' ? -1 : 1)) }
}
