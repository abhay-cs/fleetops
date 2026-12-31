// Metric definitions. One definition drives the KPI card, the "how is this calculated" popover and the drill-down
//. The Worker (worker/routes/dashboard.ts) computes the numbers from approved rows only; `records` says
// which kinds of record a number needs, so a metric whose records don't exist yet returns null instead of a made-up value.
// Adding a metric (e.g. fuel efficiency) means adding a definition here, not editing screens.

export type MetricUnit = 'cad' | 'count' | 'percent' | 'km_per_l' | 'cad_per_mile'

/** Kinds of record a metric reads. `telematics` is machine data (Samsara), not reviewed records. */
export type MetricRecord = 'work_orders' | 'purchase_orders' | 'trips' | 'fuel_purchases' | 'telematics'

export interface MetricDef {
  id: string
  label: string
  unit: MetricUnit
  /** Plain-language formula shown in the explain popover. */
  formula: string
  /** What the metric reads (shown as chips in the popover). Approved rows only. */
  sources: string[]
  /** The record types behind the number. */
  records: MetricRecord[]
  /** The query behind the number, for the popover. Parameters are the date range in scope. */
  sql: string
  /** Higher is better? Drives the colour of the change indicator. */
  goodDirection: 'up' | 'down' | 'neutral'
  target?: { value: number; label: string }
  drill: { to: string; search?: Record<string, string> }
}

export const metrics = {
  spendTotal: {
    id: 'spend.total_cad',
    label: 'Maintenance spend',
    unit: 'cad',
    formula:
      'Sum of CAD amounts on approved purchase orders (main + extras ledgers), plus approved outside-shop work orders that have no linked PO (so nothing is counted twice).',
    sources: ['purchase_orders (approved)', 'work_orders (approved)'],
    records: ['purchase_orders', 'work_orders'],
    sql: `SELECT SUM(amount_cad_minor) FROM purchase_orders
 WHERE review_status = 'approved' AND po_status = 'filled' AND po_date BETWEEN :from AND :to
UNION ALL
SELECT SUM(amount_cad_minor) FROM work_orders w
 WHERE review_status = 'approved' AND rejected_at IS NULL AND opened_on BETWEEN :from AND :to
   AND NOT EXISTS (SELECT 1 FROM purchase_orders p WHERE p.work_order_id = w.id)`,
    goodDirection: 'down',
    drill: { to: '/purchase-orders' },
  },
  workOrders: {
    id: 'wo.count',
    label: 'Work orders',
    unit: 'count',
    formula: 'Count of approved work orders opened in the date range. A work order covering three units counts once.',
    sources: ['work_orders (approved)'],
    records: ['work_orders'],
    sql: `SELECT COUNT(*) FROM work_orders
 WHERE review_status = 'approved' AND rejected_at IS NULL AND opened_on BETWEEN :from AND :to`,
    goodDirection: 'neutral',
    drill: { to: '/work-orders', search: { status: 'approved' } },
  },
  perUnit: {
    id: 'spend.per_unit_cad',
    label: 'Avg spend per unit',
    unit: 'cad',
    formula: 'Maintenance spend charged to a unit, divided by the number of active units in scope. Shop and stock purchases are excluded.',
    sources: ['purchase_orders (approved)', 'work_orders (approved)', 'units'],
    records: ['purchase_orders', 'work_orders'],
    sql: `SELECT SUM(amount_cad_minor) / (SELECT COUNT(*) FROM units WHERE status = 'active')
  FROM purchase_orders
 WHERE review_status = 'approved' AND po_status = 'filled' AND charge_target = 'unit' AND po_date BETWEEN :from AND :to`,
    goodDirection: 'down',
    drill: { to: '/analytics' },
  },
  poDue: {
    id: 'po.due_cad',
    label: 'Unpaid POs',
    unit: 'cad',
    formula: 'CAD total of approved purchase orders whose payment status is "due".',
    sources: ['purchase_orders (approved)'],
    records: ['purchase_orders'],
    sql: `SELECT SUM(amount_cad_minor) FROM purchase_orders
 WHERE review_status = 'approved' AND po_status = 'filled' AND payment_status = 'due' AND po_date BETWEEN :from AND :to`,
    goodDirection: 'down',
    drill: { to: '/purchase-orders', search: { payment: 'due' } },
  },
  fuelEfficiency: {
    id: 'fuel.km_per_l',
    label: 'Fleet fuel efficiency',
    unit: 'km_per_l',
    formula:
      "Kilometres driven ÷ litres burned, both from Samsara's fuel & energy report (engine ECU data). This is machine data, not reviewed records. Once fuel receipts are captured they are checked against it. The last ~3 days can still change while Samsara settles the report.",
    sources: ['unit_telematics_daily (Samsara)'],
    records: ['telematics'],
    sql: `SELECT SUM(distance_m) / 1000.0 / (SUM(fuel_consumed_ml) / 1000.0)
  FROM unit_telematics_daily WHERE day BETWEEN :from AND :to AND fuel_consumed_ml > 0`,
    goodDirection: 'up',
    // The office sets the real target in Settings (app_settings.fuel_target_km_per_l); 3 km/L is the default.
    target: { value: 3, label: 'Fleet target, set in Settings (3 km/L to start)' },
    drill: { to: '/analytics' },
  },
  idleShare: {
    id: 'engine.idle_share',
    label: 'Idle share',
    unit: 'percent',
    formula: 'Engine idle time ÷ total engine-on time (Samsara ECU). Idling burns fuel without moving freight.',
    sources: ['unit_telematics_daily (Samsara)'],
    records: ['telematics'],
    sql: 'SELECT SUM(idle_ms) * 1.0 / SUM(run_ms) FROM unit_telematics_daily WHERE day BETWEEN :from AND :to',
    goodDirection: 'down',
    drill: { to: '/analytics' },
  },
  crossBorder: {
    id: 'distance.us_share',
    label: 'Share of km in the US',
    unit: 'percent',
    formula: "Kilometres driven in US states ÷ all kilometres, from Samsara's IFTA jurisdiction report (monthly).",
    sources: ['unit_jurisdiction_monthly (Samsara)'],
    records: ['telematics'],
    sql: `SELECT SUM(CASE WHEN jurisdiction NOT IN ('AB','BC','MB','NB','NL','NS','NT','NU','ON','PE','QC','SK','YT') THEN total_m END) * 1.0 / SUM(total_m)
  FROM unit_jurisdiction_monthly WHERE month BETWEEN :fromMonth AND :toMonth`,
    goodDirection: 'neutral',
    drill: { to: '/analytics' },
  },
  earnings: {
    id: 'trip.earnings_cad',
    label: 'Earnings',
    unit: 'cad',
    formula: 'Sum over approved trip envelopes (by end date): rate per mile entered at review × odometer miles (end − start − personal km, × 0.621371).',
    sources: ['v_trips_approved'],
    records: ['trips'],
    sql: 'SELECT SUM(earnings_cad_minor) FROM v_trips_approved WHERE end_date BETWEEN :from AND :to',
    goodDirection: 'up',
    drill: { to: '/trips', search: { status: 'approved' } },
  },
  margin: {
    id: 'trip.margin_cad',
    label: 'Fleet margin',
    unit: 'cad',
    formula:
      'Earnings minus what the trucks cost to run: Petro-Pass fuel and DEF (CAD at the purchase-date BoC rate), tolls and other trip expenses, driver pay, and approved truck repairs (work orders + POs). Reefer fuel is charged to trailers, so it is not in this number.',
    sources: ['v_trips_approved', 'v_fuel_purchases', 'v_work_orders_approved', 'v_purchase_orders_approved'],
    records: ['trips', 'fuel_purchases', 'work_orders', 'purchase_orders'],
    sql: `SELECT SUM(earnings_cad_minor) - SUM(fuel_cad_minor + tolls_cad_minor + other_cad_minor + driver_pay_cad_minor)
     - (SELECT SUM(amount_cad_minor) FROM v_unit_spend_approved s JOIN units u ON u.id = s.unit_id WHERE u.kind = 'truck' AND s.date BETWEEN :from AND :to)
  FROM v_trip_truck_costs WHERE end_date BETWEEN :from AND :to`,
    goodDirection: 'up',
    drill: { to: '/analytics' },
  },
  fuelPerMile: {
    id: 'fuel.cost_per_mile',
    label: 'Fuel $ per mile',
    unit: 'cad_per_mile',
    formula: 'Petro-Pass diesel + DEF charged on approved trips (CAD) ÷ the trips\' odometer miles. Duplicated transactions are not counted.',
    sources: ['v_trips_approved', 'v_fuel_purchases'],
    records: ['trips', 'fuel_purchases'],
    sql: 'SELECT SUM(fuel_cad_minor) * 1.0 / SUM(miles) FROM v_trip_truck_costs WHERE end_date BETWEEN :from AND :to',
    goodDirection: 'down',
    drill: { to: '/fuel' },
  },
} satisfies Record<string, MetricDef>

export const dashboardMetrics: MetricDef[] = [metrics.earnings, metrics.margin, metrics.fuelPerMile, metrics.spendTotal, metrics.workOrders, metrics.poDue]

export function metricById(id: string): MetricDef | undefined {
  return Object.values(metrics).find((m) => m.id === id)
}
