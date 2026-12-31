// Writes seed/demo.sql: a made-up fleet for local demos. Every name, plate, VIN, amount and load here is invented.
//   npm run db:seed      (generates the file and loads it into the local D1; run it on an empty database)
import { mkdirSync, writeFileSync } from 'node:fs'

// Seeded random numbers, so every run gives the same fleet (only the dates move with today).
let s = 42
const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296)
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1))
const pick = (list) => list[int(0, list.length - 1)]
const q = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`)
const out = []
const add = (table, row) => out.push(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(q).join(', ')});`)

const DAY = 86_400_000
const today = new Date(new Date().toISOString().slice(0, 10)).getTime()
const day = (ago) => new Date(today - ago * DAY).toISOString().slice(0, 10)
const HISTORY = 125
const USER = 'demo@example.com'
const RATE_MICRO = 1_370_000
const money = (minor, currency, date) => ({
  amount_original_minor: minor,
  currency_original: currency,
  currency_source: 'explicit',
  amount_cad_minor: currency === 'USD' ? Math.round((minor * RATE_MICRO) / 1e6) : minor,
  fx_rate_micro: currency === 'USD' ? RATE_MICRO : 1_000_000,
  fx_rate_date: date,
})
const approved = (date) => ({ review_status: 'approved', approved_by: USER, approved_at: `${date}T20:00:00.000Z` })

add('app_settings', { key: 'orders_ui', value: 'on' })
add('app_settings', { key: 'fuel_target_km_per_l', value: '2.5' })
add('app_settings', { key: 'first_trip_number', value: '1001' })
for (let d = HISTORY + 5; d >= 0; d--) add('fx_rates', { pair: 'USDCAD', rate_date: day(d), rate_micro: RATE_MICRO, source: 'demo' })

const MAKES = ['Volvo', 'Freightliner', 'Kenworth', 'Peterbilt']
const trucks = Array.from({ length: 8 }, (_, i) => ({ id: `truck-${i + 1}`, no: String(701 + i), odo: int(240, 780) * 1000 }))
trucks.forEach((t, i) =>
  add('units', { id: t.id, unit_number: t.no, kind: 'truck', plate: `DEMO ${10 + i}`, province: 'MB', model_year: 2018 + (i % 7), make: MAKES[i % 4], ownership: i === 7 ? 'owner_operator' : 'owned', fuel_tank_litres: 900 }))
const trailers = Array.from({ length: 10 }, (_, i) => ({ id: `trailer-${i + 1}`, no: `T${501 + i}` }))
trailers.forEach((t, i) =>
  add('units', { id: t.id, unit_number: t.no, kind: 'trailer', unit_type: i % 3 ? 'Reefer' : 'Dry van', plate: `TRL ${40 + i}`, province: 'MB', model_year: 2015 + i, make: 'Example Trailers', ownership: 'owned' }))

const drivers = ['Alex Morgan', 'Sam Rivera', 'Jordan Lee', 'Casey Brooks', 'Taylor Quinn', 'Riley Chen', 'Jamie Novak', 'Drew Patel'].map((name, i) => ({ id: `driver-${i + 1}`, name }))
drivers.forEach((d, i) => add('drivers', { id: d.id, name: d.name, phone: `204-555-01${10 + i}`, status: 'active', pay_per_mile_minor: 60, employment: i === 7 ? 'owner_operator' : 'employee' }))
const mechanics = ['Morgan Hale', 'Robin Vance'].map((name, i) => ({ id: `mech-${i + 1}`, name }))
mechanics.forEach((m) => add('mechanics', { id: m.id, name: m.name }))
const vendors = [['Prairie Tire Demo', 'tires'], ['Northline Truck Parts', 'parts'], ['Keystone Diesel Repair', 'repair'], ['Lakeside Trailer Service', 'repair'], ['Summit Fleet Supply', 'parts']].map(([name, category], i) => ({ id: `vendor-${i + 1}`, name, category }))
vendors.forEach((v) => add('vendors', { id: v.id, canonical_name: v.name, category: v.category }))
const customers = ['Aurora Grocers', 'Maple Cold Storage', 'Great Plains Produce', 'Birch & Co. Foods', 'Red Canoe Beverages', 'Silver Birch Packaging'].map((name, i) => ({ id: `cust-${i + 1}`, name }))
customers.forEach((c) => add('customers', { id: c.id, name: c.name, default_currency: 'CAD', default_rate_type: 'flat' }))

const places = [
  ['Winnipeg', 'MB', 'CA', 49.8951, -97.1384, 0, null],
  ['Calgary', 'AB', 'CA', 51.0447, -114.0719, 1330, null],
  ['Regina', 'SK', 'CA', 50.4452, -104.6189, 575, null],
  ['Thunder Bay', 'ON', 'CA', 48.3809, -89.2477, 700, null],
  ['Fargo', 'ND', 'US', 46.8772, -96.7898, 360, 'poe-emerson'],
  ['Minneapolis', 'MN', 'US', 44.9778, -93.265, 735, 'poe-emerson'],
  ['Chicago', 'IL', 'US', 41.8781, -87.6298, 1390, 'poe-emerson'],
].map(([city, region, country, lat, lon, km, port], i) => ({ id: `loc-${i + 1}`, city, region, country, lat, lon, km, port }))
places.forEach((p) => add('locations', { id: p.id, label: p.km ? `${p.city} warehouse` : 'Home yard', address: `100 Example St, ${p.city}, ${p.region}`, city: p.city, region: p.region, country: p.country, lat: p.lat, lon: p.lon, created_by: USER }))
const [home, ...away] = places

add('fuel_uploads', { id: 'fuel-up-1', filename: 'demo-fuel.xlsx', sha256: 'demo', account: '1000000001', period_from: day(HISTORY), period_to: day(1), status: 'applied' })
trucks.forEach((t, i) => add('fuel_cards', { card: `00${10 + i}`, unit_id: t.id }))

let seq = 1000
let fuelNo = 0
const legs = [] // built first, so trip numbers follow pickup order across the fleet
trucks.forEach((truck, ti) => {
  let ago = HISTORY - int(0, 4)
  while (ago > 5) {
    const place = pick(away)
    const oneWay = Math.max(1, Math.ceil(place.km / 800))
    const days = Math.min(ago - 1, oneWay * 2)
    legs.push({ truck, ti, place, start: ago, end: ago - days })
    ago -= days + int(1, 3)
  }
})
legs.sort((a, b) => b.start - a.start || a.ti - b.ti)

for (const leg of legs) {
  const { truck, place } = leg
  const driver = drivers[leg.ti]
  const trailer = pick(trailers)
  const n = ++seq
  const id = `trip-${n}`
  const [start, end] = [day(leg.start), day(leg.end)]
  const km = place.km * 2 + int(10, 60)
  const usd = place.country === 'US'
  const customer = pick(customers)
  const price = Math.round((km * int(195, 260)) / (usd ? 1.37 : 1) / 5000) * 5000
  const m = money(price, usd ? 'USD' : 'CAD', start)
  const miles = Math.round(km / 1.609344)
  const base = { origin_id: home.id, destination_id: place.id, port_id: place.port, pickup_on: start, delivery_on: day(Math.ceil((leg.start + leg.end) / 2)), created_by: USER, updated_by: USER }
  const pricing = { rate_type: 'flat', unit_price_minor: price, quantity: 1, ...m }
  add('dispatches', { id: `disp-${n}`, seq: n, customer_id: customer.id, planned_km: km, ...base, ...pricing, driver_id: driver.id, unit_id: truck.id, driver_pay_type: 'per_mile', driver_pay_unit_minor: 60, driver_pay_quantity: miles, driver_pay_minor: miles * 60 })
  add('orders', { id: `ord-${n}`, order_number: `DEMO-${n}`, ...base })
  add('order_customers', { id: `oc-${n}`, order_id: `ord-${n}`, customer_id: customer.id, position: 0, ...pricing })
  add('order_trips', { order_id: `ord-${n}`, dispatch_id: `disp-${n}`, position: 0, share_cad_minor: m.amount_cad_minor })

  const waiting = leg.end <= 3 // the newest sheets are still waiting for a person to check them
  add('trips', { id, unit_id: truck.id, raw_unit_text: truck.no, start_date: start, end_date: end, start_at: `${start}T13:00:00.000Z`, end_at: `${end}T23:00:00.000Z`, odometer_start_km: truck.odo, odometer_end_km: truck.odo + km, ...(waiting ? { review_status: 'needs_review' } : approved(end)) })
  truck.odo += km
  add('trip_numbers', { trip_id: id, position: 0, number: String(n) })
  add('trip_drivers', { trip_id: id, position: 0, driver_id: driver.id, read_text: driver.name, confidence: 0.97 })
  add('trip_dispatches', { trip_id: id, dispatch_id: `disp-${n}` })
  add('trip_stops', { id: `${id}-s1`, trip_id: id, position: 0, stop_date: start, city: home.city, region: home.region, customer: '', trailer_id: trailer.id, raw_trailer_text: trailer.no, marks: '["loaded"]' })
  add('trip_stops', { id: `${id}-s2`, trip_id: id, position: 1, stop_date: base.delivery_on, city: place.city, region: place.region, customer: customer.name, trailer_id: trailer.id, raw_trailer_text: trailer.no, marks: '["empty"]' })
  if (usd) {
    add('trip_expenses', { id: `${id}-e1`, trip_id: id, position: 0, expense_date: start, raw_unit_text: truck.no, description: 'Border crossing fee', category: 'border', usd_written_minor: 1500, location: 'Pembina', ...money(1500, 'USD', start) })
  }

  const litres = Math.round(km * (0.36 + rnd() * 0.07))
  const fills = Math.max(1, Math.ceil(litres / 650))
  for (let f = 0; f < fills; f++) {
    const f1 = Math.round(litres / fills)
    const at = f % 2 ? place : home
    const date = f % 2 ? base.delivery_on : start
    const unitPrice = at.country === 'US' ? 95 + int(0, 12) : 142 + int(0, 18)
    const net = f1 * unitPrice
    add('trip_fuel_lines', { id: `${id}-f${f}`, trip_id: id, position: f, kind: 'diesel', line_date: date, at: `${date}T18:00:00.000Z`, station: 'Demo Truck Stop', city: at.city, region: at.region, qty: f1, qty_unit: 'L', lat: at.lat, lon: at.lon })
    add('fuel_purchases', { id: `fuel-${++fuelNo}`, upload_id: 'fuel-up-1', card: `00${10 + leg.ti}`, unit_id: truck.id, purchased_at: `${date}T18:00:00.000Z`, local_date: date, local_time: '12:00', station: 'DEMO TRUCK STOP', city: at.city.toUpperCase(), region: at.region, country: at.country, product_raw: 'DIESEL', kind: 'diesel', litres: f1, gross_minor: net, trip_id: waiting ? null : id, check_status: waiting ? 'no_trip' : 'matched', dedupe_key: `demo-${fuelNo}`, trip_line_id: waiting ? null : `${id}-f${f}`, ...money(net, at.country === 'US' ? 'USD' : 'CAD', date), ...approved(date) })
  }
  const span = leg.start - leg.end + 1
  for (let d = leg.start; d >= leg.end; d--)
    add('unit_telematics_daily', { unit_id: truck.id, day: day(d), distance_m: Math.round((km * 1000) / span), fuel_consumed_ml: Math.round((litres * 1000) / span), idle_ms: int(20, 90) * 60_000, run_ms: int(6, 10) * 3_600_000, source: 'demo' })
}
trucks.forEach((t) => add('meter_readings', { id: `meter-${t.id}`, unit_id: t.id, meter_type: 'odometer', value: t.odo, unit: 'km', read_at: `${day(1)}T12:00:00.000Z`, source: 'manual' }))

const JOBS = [
  ['Oil and filter change, greased chassis', 'parts', 1, [180, 420]],
  ['Replaced two drive tires', 'tires', 0, [900, 1600]],
  ['Rear brake shoes and drums', 'repair', 2, [650, 1900]],
  ['Fixed trailer door hinge and seal', 'repair', 3, [150, 600]],
  ['Replaced marker lights and wiring', 'parts', 4, [60, 240]],
]
for (let i = 1; i <= 36; i++) {
  const date = day(int(1, HISTORY - 3))
  const [text, category, v, [lo, hi]] = pick(JOBS)
  const unit = pick([...trucks, ...trucks, ...trailers])
  const inHouse = rnd() < 0.5
  const mech = pick(mechanics)
  const state = i % 9 === 0 ? { review_status: 'needs_review' } : approved(date)
  add('work_orders', { id: `wo-${i}`, legacy_number: String(300 + i), opened_on: date, repairs_text: text, performed_by_text: inHouse ? mech.name : vendors[v].name, performed_by_vendor_id: inHouse ? null : vendors[v].id, performed_by_mechanic_id: inHouse ? mech.id : null, raw_unit_text: unit.no, ...state })
  add('work_order_units', { work_order_id: `wo-${i}`, unit_id: unit.id })
  add('purchase_orders', { id: `po-${i}`, po_number: String(8000 + i), po_date: date, charge_target: 'unit', unit_id: unit.id, raw_unit_text: unit.no, vendor_id: vendors[v].id, raw_vendor_text: vendors[v].name, category, description: text, work_order_id: `wo-${i}`, po_status: 'filled', payment_status: rnd() < 0.7 ? 'paid' : 'due', payment_method: 'visa', ...money(int(lo, hi) * 100, 'CAD', date), ...state })
}

// One photo waiting in the review queue: a drawn sample sheet, with the values and confidence a vision model would return.
add('documents', { id: 'doc-sample', doc_type: 'work_order', source_channel: 'web', r2_key: 'demo/work-order.png', original_filename: 'sample-work-order.png', status: 'needs_review', submitted_by: USER })
add('document_pages', { id: 'page-sample', document_id: 'doc-sample', page_no: 1, side: 'front', r2_key: 'demo/work-order.png', mime: 'image/png' })
const read = {
  legacyNumber: ['341', 0.98], openedOn: ['2026-12-28', 0.95], units: ['703', 0.97], partsUsed: ['BR-4707 x2, AF-118', 0.46], performedByText: ['Robin Vance', 0.93], odometer: ['594210', 0.95],
  repairsText: ['Replaced rear brake shoes both sides. Checked air lines, tightened loose fitting. Road test OK', 0.94], invoiceNumber: [null, 0], amount: [null, 0], currency: [null, 0], safetyDue: [null, 0],
}
add('extractions', { id: 'ext-sample', document_id: 'doc-sample', model: 'sample (no model was called)', raw_output: JSON.stringify(Object.fromEntries(Object.entries(read).map(([k, [value, confidence]]) => [k, { value, confidence }]))), field_confidence: JSON.stringify(Object.fromEntries(Object.entries(read).map(([k, [, c]]) => [k, c]))) })
add('work_orders', { id: 'wo-sample', document_id: 'doc-sample', legacy_number: '341', opened_on: '2026-12-28', repairs_text: read.repairsText[0], parts_used_text: read.partsUsed[0], performed_by_text: 'Robin Vance', performed_by_mechanic_id: 'mech-2', raw_unit_text: '703', odometer: 594210, odometer_unit: 'km', review_status: 'needs_review' })
add('work_order_units', { work_order_id: 'wo-sample', unit_id: 'truck-3' })

mkdirSync('seed', { recursive: true })
writeFileSync('seed/demo.sql', `-- Generated by scripts/seed-demo.mjs. Made-up data only.\n${out.join('\n')}\n`)
console.log(`seed/demo.sql: ${legs.length} trips, ${fuelNo} fuel purchases, ${out.length} rows`)
