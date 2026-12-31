// Dispatch rows on D1 → the `Dispatch` the screens and the trip model use. Shared by the dispatch routes and by the trips
// code (worker/trips/*), so it lives outside both. `toDispatch` is the plain row; trip links and actuals are added on top
// by worker/trips/dispatchActual.ts.
import { dispatchNumber } from '../../shared/dispatch'
import type { Currency, Dispatch, Location, RateType, UnitRef } from '../../shared/types'

// ------------------------------------------------------------------ rows → API shapes

export interface LocationRow {
  id: string
  label: string | null
  address: string
  city: string
  region: string
  country: 'CA' | 'US'
  lat: number
  lon: number
  place_id: string | null
  precision: Location['precision'] | null
}

export const toLocation = (r: LocationRow): Location => ({
  id: r.id,
  label: r.label,
  address: r.address,
  city: r.city,
  region: r.region,
  country: r.country,
  lat: r.lat,
  lon: r.lon,
  placeId: r.place_id,
  precision: r.precision ?? undefined,
})

export interface DispatchRow {
  id: string
  seq: number
  customer_id: string
  customer_name: string
  port_id: string | null
  port_name: string | null
  port_lat: number | null
  port_lon: number | null
  planned_km: number | null
  rate_type: RateType
  unit_price_minor: number
  quantity: number
  amount_original_minor: number
  currency_original: Currency
  currency_source: 'explicit' | 'assumed'
  amount_cad_minor: number | null
  fx_rate_micro: number | null
  fx_rate_date: string | null
  fx_provisional: number
  driver_id: string | null
  driver_name: string | null
  driver_pay_type: RateType | null
  driver_pay_unit_minor: number | null
  driver_pay_quantity: number | null
  driver_pay_minor: number | null
  unit_id: string | null
  unit_number: string | null
  unit_kind: UnitRef['kind'] | null
  pickup_on: string
  delivery_on: string | null
  created_by: string
  created_at: string
  updated_by: string
  updated_at: string
  origin: string // JSON of the origin location row
  destination: string // JSON of the destination location row
}

export const LOC_JSON = (a: string) =>
  `json_object('id', ${a}.id, 'label', ${a}.label, 'address', ${a}.address, 'city', ${a}.city, 'region', ${a}.region, 'country', ${a}.country,
               'lat', ${a}.lat, 'lon', ${a}.lon, 'place_id', ${a}.place_id, 'precision', ${a}.precision)`

const DISPATCH_FROM = `
  FROM dispatches d
  JOIN customers c ON c.id = d.customer_id
  JOIN locations o ON o.id = d.origin_id
  JOIN locations t ON t.id = d.destination_id
  LEFT JOIN ports_of_entry p ON p.id = d.port_id
  LEFT JOIN drivers dr ON dr.id = d.driver_id
  LEFT JOIN units u ON u.id = d.unit_id`

export const DISPATCH_SELECT = `SELECT d.*, c.name AS customer_name, p.name AS port_name, p.lat AS port_lat, p.lon AS port_lon,
       dr.name AS driver_name, u.unit_number, u.kind AS unit_kind, ${LOC_JSON('o')} AS origin, ${LOC_JSON('t')} AS destination
  ${DISPATCH_FROM}`

export function toDispatch(r: DispatchRow): Dispatch {
  return {
    id: r.id,
    number: dispatchNumber(r.seq),
    customer: { id: r.customer_id, name: r.customer_name },
    origin: toLocation(JSON.parse(r.origin) as LocationRow),
    destination: toLocation(JSON.parse(r.destination) as LocationRow),
    port: r.port_id ? { id: r.port_id, name: r.port_name!, lat: r.port_lat!, lon: r.port_lon! } : null,
    plannedKm: r.planned_km,
    rate: {
      amountOriginalMinor: r.amount_original_minor,
      currencyOriginal: r.currency_original,
      currencySource: r.currency_source,
      amountCadMinor: r.amount_cad_minor,
      fxRateMicro: r.fx_rate_micro,
      fxRateDate: r.fx_rate_date,
      fxProvisional: r.fx_provisional === 1,
    },
    pricing: { type: r.rate_type, unitPriceMinor: r.unit_price_minor, quantity: r.quantity },
    driver: r.driver_id ? { id: r.driver_id, name: r.driver_name ?? '?' } : null,
    driverPay:
      r.driver_pay_type && r.driver_pay_unit_minor != null && r.driver_pay_minor != null
        ? { type: r.driver_pay_type, unitPriceMinor: r.driver_pay_unit_minor, quantity: r.driver_pay_quantity ?? 1, totalMinor: r.driver_pay_minor }
        : null,
    unit: r.unit_id ? { id: r.unit_id, unitNumber: r.unit_number ?? '?', kind: r.unit_kind ?? 'truck' } : null,
    pickupOn: r.pickup_on,
    deliveryOn: r.delivery_on,
    tripSheetIds: [], // the envelope it is on and its actuals: withTripLinks (worker/trips/dispatchActual.ts)
    actual: null,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  }
}

export async function loadDispatch(db: D1Database, id: string): Promise<Dispatch | null> {
  const row = await db.prepare(`${DISPATCH_SELECT} WHERE d.id = ?`).bind(id).first<DispatchRow>()
  return row ? toDispatch(row) : null
}

/** Dispatches by id, for the trips that carry them (a few dozen at most per call: ids are bound in chunks). */
export async function loadDispatchesByIds(db: D1Database, ids: readonly string[]): Promise<Dispatch[]> {
  const out: Dispatch[] = []
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80)
    const { results } = await db.prepare(`${DISPATCH_SELECT} WHERE d.id IN (${part.map(() => '?').join(',')})`).bind(...part).all<DispatchRow>()
    out.push(...results.map(toDispatch))
  }
  return out
}

/** Every dispatch, newest first (link suggestions on an envelope). */
export async function loadAllDispatches(db: D1Database): Promise<Dispatch[]> {
  const { results } = await db.prepare(`${DISPATCH_SELECT} ORDER BY d.pickup_on DESC, d.seq DESC LIMIT 5000`).all<DispatchRow>()
  return results.map(toDispatch)
}
