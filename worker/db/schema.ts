// Typed mirror of migrations/*.sql for Drizzle queries.
// The SQL migrations are the source of truth; test/schema-parity.test.ts fails if the two drift.
// CHECK constraints and partial indexes live only in SQL; the literal unions here document them for TypeScript.
import { sql } from 'drizzle-orm'
import { integer, primaryKey, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'

const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
const createdAt = () => text('created_at').notNull().default(nowIso)
const updatedAt = () => text('updated_at').notNull().default(nowIso)

/** Shared money column block (see 0001_init.sql, "Money columns"). */
const money = () => ({
  amountOriginalMinor: integer('amount_original_minor'),
  currencyOriginal: text('currency_original', { enum: ['CAD', 'USD'] }),
  currencySource: text('currency_source', { enum: ['explicit', 'assumed'] }),
  amountCadMinor: integer('amount_cad_minor'),
  fxRateMicro: integer('fx_rate_micro'),
  fxRateDate: text('fx_rate_date'),
  fxProvisional: integer('fx_provisional').notNull().default(0),
})

/** Review contract every record table follows. */
const review = () => ({
  reviewStatus: text('review_status', { enum: ['draft', 'needs_review', 'approved'] })
    .notNull()
    .default('draft'),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
})

// ---------------------------------------------------------------- reference

export const units = sqliteTable('units', {
  id: text('id').primaryKey(),
  unitNumber: text('unit_number').notNull(),
  kind: text('kind', { enum: ['truck', 'trailer'] }).notNull(),
  unitType: text('unit_type'),
  plate: text('plate'),
  province: text('province'),
  vin: text('vin'),
  modelYear: integer('model_year'),
  make: text('make'),
  ownership: text('ownership', { enum: ['owned', 'leased', 'owner_operator'] }),
  status: text('status', { enum: ['active', 'inactive', 'sold'] }).notNull().default('active'),
  activeTo: text('active_to'),
  notes: text('notes'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  // 0002
  samsaraVehicleId: text('samsara_vehicle_id'),
  fuelTankLitres: integer('fuel_tank_litres'),
  source: text('source').notNull().default('manual'),
})

export const unitAliases = sqliteTable('unit_aliases', {
  alias: text('alias').primaryKey(),
  unitId: text('unit_id').notNull().references(() => units.id),
})

export const mechanics = sqliteTable('mechanics', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  status: text('status', { enum: ['active', 'inactive'] }).notNull().default('active'),
  createdAt: createdAt(),
  updatedAt: text('updated_at'),
})

export const drivers = sqliteTable('drivers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  phone: text('phone'),
  status: text('status', { enum: ['active', 'inactive'] }).notNull().default('active'),
  createdAt: createdAt(),
  // 0002
  samsaraDriverId: text('samsara_driver_id'),
  // 0007
  payPerMileMinor: integer('pay_per_mile_minor'),
  updatedAt: text('updated_at'),
  // 0020: employee | owner_operator (app-validated)
  employment: text('employment'),
})

export const driverAliases = sqliteTable('driver_aliases', {
  alias: text('alias').primaryKey(),
  driverId: text('driver_id').notNull().references(() => drivers.id),
})

export const vendors = sqliteTable('vendors', {
  id: text('id').primaryKey(),
  canonicalName: text('canonical_name').notNull().unique(),
  category: text('category'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: createdAt(),
})

export const vendorAliases = sqliteTable('vendor_aliases', {
  alias: text('alias').primaryKey(),
  vendorId: text('vendor_id').notNull().references(() => vendors.id),
})

export const fxRates = sqliteTable(
  'fx_rates',
  {
    pair: text('pair').notNull().default('USDCAD'),
    rateDate: text('rate_date').notNull(),
    rateMicro: integer('rate_micro').notNull(),
    source: text('source').notNull().default('bank_of_canada'),
    fetchedAt: text('fetched_at').notNull().default(nowIso),
  },
  (t) => [primaryKey({ columns: [t.pair, t.rateDate] })],
)

// ------------------------------------------------------------------ capture

export const documents = sqliteTable('documents', {
  id: text('id').primaryKey(),
  docType: text('doc_type').notNull(),
  sourceChannel: text('source_channel').notNull(),
  r2Key: text('r2_key'),
  originalFilename: text('original_filename'),
  status: text('status', {
    enum: ['received', 'extracting', 'needs_review', 'approved', 'rejected', 'failed'],
  })
    .notNull()
    .default('received'),
  submittedBy: text('submitted_by'),
  createdAt: createdAt(),
  // 0005
  batchId: text('batch_id'),
  telegramChatId: integer('telegram_chat_id'),
  telegramMessageId: integer('telegram_message_id'),
  extractingSince: text('extracting_since'),
  // 0006
  heldReason: text('held_reason'),
})

// 0005: one row per photo (trip envelope = front + back)
export const documentPages = sqliteTable('document_pages', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull(),
  pageNo: integer('page_no').notNull(),
  side: text('side', { enum: ['front', 'back'] }),
  r2Key: text('r2_key').notNull(),
  mime: text('mime').notNull(),
  createdAt: createdAt(),
  // 0006
  sha256: text('sha256'),
  telegramFileUniqueId: text('telegram_file_unique_id'),
})

// 0006: monthly scan limits per document type
export const captureLimits = sqliteTable('capture_limits', {
  docType: text('doc_type').primaryKey(),
  monthlyLimit: integer('monthly_limit').notNull(),
  updatedAt: updatedAt(),
})

export const captureBatches = sqliteTable('capture_batches', {
  id: text('id').primaryKey(),
  docType: text('doc_type').notNull(),
  channel: text('channel').notNull(),
  startedBy: text('started_by'),
  telegramChatId: integer('telegram_chat_id'),
  statusMessageId: integer('status_message_id'),
  startedAt: text('started_at').notNull().default(nowIso),
  closedAt: text('closed_at'),
})

export const telegramUpdates = sqliteTable('telegram_updates', {
  updateId: integer('update_id').primaryKey(),
  receivedAt: text('received_at').notNull().default(nowIso),
})

export const telegramSessions = sqliteTable('telegram_sessions', {
  chatId: integer('chat_id').primaryKey(),
  userId: integer('user_id'),
  mode: text('mode').notNull().default('idle'),
  batchId: text('batch_id'),
  frontKey: text('front_key'),
  frontMime: text('front_mime'),
  frontFileId: text('front_file_id'),
  backKey: text('back_key'),
  backMime: text('back_mime'),
  backFileId: text('back_file_id'),
  // 0006
  frontFileUniqueId: text('front_file_unique_id'),
  backFileUniqueId: text('back_file_unique_id'),
  promptMessageId: integer('prompt_message_id'),
  updatedAt: updatedAt(),
})

export const extractions = sqliteTable('extractions', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id),
  model: text('model').notNull(),
  rawOutput: text('raw_output').notNull(),
  fieldConfidence: text('field_confidence'),
  costMicro: integer('cost_micro'),
  createdAt: createdAt(),
})

export const fieldCorrections = sqliteTable('field_corrections', {
  id: text('id').primaryKey(),
  documentId: text('document_id').references(() => documents.id),
  recordTable: text('record_table').notNull(),
  recordId: text('record_id').notNull(),
  field: text('field').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  correctedBy: text('corrected_by'),
  correctedAt: text('corrected_at').notNull().default(nowIso),
})

// -------------------------------------------------------------- work orders

export const workOrders = sqliteTable('work_orders', {
  id: text('id').primaryKey(),
  legacyNumber: text('legacy_number'),
  documentId: text('document_id').references(() => documents.id),
  openedOn: text('opened_on'),
  repairsText: text('repairs_text'),
  performedByText: text('performed_by_text'),
  performedByVendorId: text('performed_by_vendor_id').references(() => vendors.id),
  // 0017
  performedByMechanicId: text('performed_by_mechanic_id').references(() => mechanics.id),
  invoiceNumber: text('invoice_number'),
  odometer: integer('odometer'),
  odometerUnit: text('odometer_unit', { enum: ['km', 'mi'] }),
  ...money(),
  ...review(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  // 0004
  safetyDue: text('safety_due'),
  // 0008
  partsUsedText: text('parts_used_text'),
  // 0009
  rawUnitText: text('raw_unit_text'),
  rejectedAt: text('rejected_at'),
  rejectedBy: text('rejected_by'),
  rejectedReason: text('rejected_reason'),
})

export const workOrderUnits = sqliteTable(
  'work_order_units',
  {
    workOrderId: text('work_order_id').notNull().references(() => workOrders.id),
    unitId: text('unit_id').notNull().references(() => units.id),
  },
  (t) => [primaryKey({ columns: [t.workOrderId, t.unitId] })],
)

// ----------------------------------------------------------- purchase orders

export const purchaseOrders = sqliteTable('purchase_orders', {
  id: text('id').primaryKey(),
  ledger: text('ledger', { enum: ['main', 'extras'] }).notNull().default('main'),
  poNumber: text('po_number'),
  poDate: text('po_date'),
  chargeTarget: text('charge_target', { enum: ['unit', 'shop', 'stock', 'other'] })
    .notNull()
    .default('unit'),
  unitId: text('unit_id').references(() => units.id),
  rawUnitText: text('raw_unit_text'),
  vendorId: text('vendor_id').references(() => vendors.id),
  rawVendorText: text('raw_vendor_text'),
  category: text('category'),
  description: text('description'),
  invoiceNumber: text('invoice_number'),
  workOrderId: text('work_order_id').references(() => workOrders.id),
  poStatus: text('po_status', { enum: ['issued', 'filled', 'void'] }).notNull().default('issued'),
  paymentStatus: text('payment_status', { enum: ['unknown', 'due', 'paid'] })
    .notNull()
    .default('unknown'),
  paymentMethod: text('payment_method'),
  processed: integer('processed').notNull().default(0),
  ...money(),
  documentId: text('document_id').references(() => documents.id),
  ...review(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const purchaseOrderLines = sqliteTable('purchase_order_lines', {
  id: text('id').primaryKey(),
  purchaseOrderId: text('purchase_order_id').notNull().references(() => purchaseOrders.id),
  partNumber: text('part_number'),
  description: text('description'),
  quantity: real('quantity').notNull().default(1),
  unitPriceMinor: integer('unit_price_minor'),
})

// ---------------------------------------------------------------- telemetry

export const meterReadings = sqliteTable('meter_readings', {
  id: text('id').primaryKey(),
  unitId: text('unit_id').notNull().references(() => units.id),
  meterType: text('meter_type').notNull(),
  value: real('value').notNull(),
  unit: text('unit').notNull(),
  readAt: text('read_at').notNull(),
  source: text('source').notNull(),
})

// ------------------------------------------------------------ import + QA

export const importBatches = sqliteTable('import_batches', {
  id: text('id').primaryKey(),
  sourceFile: text('source_file').notNull(),
  sheetName: text('sheet_name'),
  rowCount: integer('row_count'),
  importedAt: text('imported_at').notNull().default(nowIso),
})

export const importRows = sqliteTable('import_rows', {
  id: text('id').primaryKey(),
  batchId: text('batch_id').notNull().references(() => importBatches.id),
  rowNumber: integer('row_number').notNull(),
  rawJson: text('raw_json').notNull(),
  targetTable: text('target_table'),
  targetId: text('target_id'),
  status: text('status', { enum: ['imported', 'needs_review', 'skipped'] }).notNull().default('imported'),
  issues: text('issues'),
})

export const dataFlags = sqliteTable('data_flags', {
  id: text('id').primaryKey(),
  recordTable: text('record_table').notNull(),
  recordId: text('record_id').notNull(),
  rule: text('rule').notNull(),
  severity: text('severity', { enum: ['info', 'warning', 'error'] }).notNull().default('warning'),
  status: text('status', { enum: ['open', 'resolved', 'dismissed'] }).notNull().default('open'),
  detail: text('detail'),
  createdAt: createdAt(),
  resolvedAt: text('resolved_at'),
  // 0002: json evidence behind a verification flag
  evidence: text('evidence'),
})

// ---------------------------------------------------------------- samsara (0002)

export const unitLive = sqliteTable('unit_live', {
  unitId: text('unit_id').primaryKey().references(() => units.id),
  observedAt: text('observed_at').notNull(),
  latitude: real('latitude'),
  longitude: real('longitude'),
  headingDeg: real('heading_deg'),
  speedKph: real('speed_kph'),
  place: text('place'),
  odometerM: integer('odometer_m'),
  odometerSource: text('odometer_source'),
  engineSeconds: integer('engine_seconds'),
  fuelPercent: real('fuel_percent'),
  engineState: text('engine_state'),
  faultCodes: text('fault_codes'),
  updatedAt: updatedAt(),
})

export const unitTelematicsDaily = sqliteTable(
  'unit_telematics_daily',
  {
    unitId: text('unit_id').notNull().references(() => units.id),
    day: text('day').notNull(),
    distanceM: integer('distance_m').notNull().default(0),
    fuelConsumedMl: integer('fuel_consumed_ml'),
    idleMs: integer('idle_ms'),
    runMs: integer('run_ms'),
    source: text('source').notNull().default('samsara_fuel_energy'),
    syncedAt: text('synced_at').notNull().default(nowIso),
  },
  (t) => [primaryKey({ columns: [t.unitId, t.day] })],
)

export const unitJurisdictionMonthly = sqliteTable(
  'unit_jurisdiction_monthly',
  {
    unitId: text('unit_id').notNull().references(() => units.id),
    month: text('month').notNull(),
    jurisdiction: text('jurisdiction').notNull(),
    totalM: integer('total_m').notNull(),
    taxableM: integer('taxable_m').notNull(),
    syncedAt: text('synced_at').notNull().default(nowIso),
  },
  (t) => [primaryKey({ columns: [t.unitId, t.month, t.jurisdiction] })],
)

export const driverVehicleAssignments = sqliteTable('driver_vehicle_assignments', {
  id: text('id').primaryKey(),
  unitId: text('unit_id').notNull().references(() => units.id),
  driverId: text('driver_id').references(() => drivers.id),
  samsaraDriverId: text('samsara_driver_id').notNull(),
  startAt: text('start_at').notNull(),
  endAt: text('end_at'),
  source: text('source').notNull().default('samsara'),
})

export const samsaraVehicleMatches = sqliteTable('samsara_vehicle_matches', {
  samsaraVehicleId: text('samsara_vehicle_id').primaryKey(),
  samsaraName: text('samsara_name'),
  vin: text('vin'),
  plate: text('plate'),
  make: text('make'),
  model: text('model'),
  modelYear: integer('model_year'),
  proposedUnitId: text('proposed_unit_id').references(() => units.id),
  matchRule: text('match_rule'),
  status: text('status', { enum: ['pending', 'confirmed', 'skipped'] }).notNull().default('pending'),
  seenAt: text('seen_at').notNull().default(nowIso),
})

// ---------------------------------------------------------------- live updates (0003)

export const changeLog = sqliteTable('change_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  topic: text('topic').notNull(),
  recordId: text('record_id'),
  at: text('at').notNull().default(nowIso),
})

export const samsaraSyncRuns = sqliteTable('samsara_sync_runs', {
  id: text('id').primaryKey(),
  job: text('job').notNull(),
  windowFrom: text('window_from'),
  windowTo: text('window_to'),
  status: text('status', { enum: ['running', 'ok', 'error'] }).notNull(),
  rows: integer('rows').notNull().default(0),
  error: text('error'),
  startedAt: text('started_at').notNull().default(nowIso),
  finishedAt: text('finished_at'),
})

// ------------------------------------------------------------------ dispatch (0007)

export const customers = sqliteTable('customers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  defaultCurrency: text('default_currency', { enum: ['CAD', 'USD'] }).notNull().default('CAD'),
  defaultRateType: text('default_rate_type').notNull().default('flat'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const locations = sqliteTable('locations', {
  id: text('id').primaryKey(),
  label: text('label'),
  address: text('address').notNull(),
  city: text('city').notNull(),
  region: text('region').notNull(),
  country: text('country', { enum: ['CA', 'US'] }).notNull(),
  lat: real('lat').notNull(),
  lon: real('lon').notNull(),
  placeId: text('place_id'),
  precision: text('precision'),
  coordSource: text('coord_source'),
  createdBy: text('created_by'),
  createdAt: createdAt(),
})

export const portsOfEntry = sqliteTable('ports_of_entry', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  lat: real('lat').notNull(),
  lon: real('lon').notNull(),
  active: integer('active').notNull().default(1),
})

export const dispatches = sqliteTable('dispatches', {
  id: text('id').primaryKey(),
  seq: integer('seq').notNull().unique(),
  customerId: text('customer_id').notNull().references(() => customers.id),
  originId: text('origin_id').notNull().references(() => locations.id),
  destinationId: text('destination_id').notNull().references(() => locations.id),
  portId: text('port_id').references(() => portsOfEntry.id),
  plannedKm: integer('planned_km'),
  rateType: text('rate_type').notNull().default('flat'),
  unitPriceMinor: integer('unit_price_minor').notNull(),
  quantity: integer('quantity').notNull().default(1),
  amountOriginalMinor: integer('amount_original_minor').notNull(),
  currencyOriginal: text('currency_original', { enum: ['CAD', 'USD'] }).notNull(),
  currencySource: text('currency_source', { enum: ['explicit', 'assumed'] }).notNull().default('explicit'),
  amountCadMinor: integer('amount_cad_minor'),
  fxRateMicro: integer('fx_rate_micro'),
  fxRateDate: text('fx_rate_date'),
  fxProvisional: integer('fx_provisional').notNull().default(0),
  driverId: text('driver_id').references(() => drivers.id),
  unitId: text('unit_id').references(() => units.id),
  pickupOn: text('pickup_on').notNull(),
  deliveryOn: text('delivery_on'),
  createdBy: text('created_by').notNull(),
  createdAt: createdAt(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: updatedAt(),
  // 0010
  driverPayType: text('driver_pay_type'),
  driverPayUnitMinor: integer('driver_pay_unit_minor'),
  driverPayQuantity: integer('driver_pay_quantity'),
  driverPayMinor: integer('driver_pay_minor'),
})

export const dispatchEdits = sqliteTable('dispatch_edits', {
  id: text('id').primaryKey(),
  dispatchId: text('dispatch_id').notNull().references(() => dispatches.id),
  field: text('field').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  editedBy: text('edited_by').notNull(),
  editedAt: text('edited_at').notNull().default(nowIso),
})

// 0020: orders (TMS order number), who pays what, the trips on each order, extra charges on a trip
export const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  orderNumber: text('order_number'),
  originId: text('origin_id').notNull().references(() => locations.id),
  destinationId: text('destination_id').notNull().references(() => locations.id),
  portId: text('port_id').references(() => portsOfEntry.id),
  pickupOn: text('pickup_on').notNull(),
  deliveryOn: text('delivery_on'),
  createdBy: text('created_by').notNull(),
  createdAt: createdAt(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: updatedAt(),
})

export const orderCustomers = sqliteTable('order_customers', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id),
  customerId: text('customer_id').notNull().references(() => customers.id),
  position: integer('position').notNull(),
  rateType: text('rate_type').notNull().default('flat'),
  unitPriceMinor: integer('unit_price_minor').notNull(),
  quantity: integer('quantity').notNull().default(1),
  amountOriginalMinor: integer('amount_original_minor').notNull(),
  currencyOriginal: text('currency_original', { enum: ['CAD', 'USD'] }).notNull(),
  currencySource: text('currency_source', { enum: ['explicit', 'assumed'] }).notNull().default('explicit'),
  amountCadMinor: integer('amount_cad_minor'),
  fxRateMicro: integer('fx_rate_micro'),
  fxRateDate: text('fx_rate_date'),
  fxProvisional: integer('fx_provisional').notNull().default(0),
})

export const orderTrips = sqliteTable(
  'order_trips',
  {
    orderId: text('order_id').notNull().references(() => orders.id),
    dispatchId: text('dispatch_id').notNull().references(() => dispatches.id),
    position: integer('position').notNull(),
    shareBp: integer('share_bp'),
    shareCadMinor: integer('share_cad_minor'),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.dispatchId] })],
)

export const dispatchCharges = sqliteTable('dispatch_charges', {
  id: text('id').primaryKey(),
  dispatchId: text('dispatch_id').notNull().references(() => dispatches.id),
  kind: text('kind', { enum: ['cost', 'money'] }).notNull(),
  label: text('label').notNull(),
  amountOriginalMinor: integer('amount_original_minor').notNull(),
  currencyOriginal: text('currency_original', { enum: ['CAD', 'USD'] }).notNull(),
  amountCadMinor: integer('amount_cad_minor'),
  fxRateMicro: integer('fx_rate_micro'),
  fxRateDate: text('fx_rate_date'),
  fxProvisional: integer('fx_provisional').notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: createdAt(),
})

export const orderEdits = sqliteTable('order_edits', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id),
  field: text('field').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  editedBy: text('edited_by').notNull(),
  editedAt: text('edited_at').notNull().default(nowIso),
})

// 0022: stops between an order's pickup and delivery; the places a trip drives through between its from and to
export const orderStops = sqliteTable('order_stops', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id),
  position: integer('position').notNull(),
  kind: text('kind').notNull(),
  locationId: text('location_id').notNull().references(() => locations.id),
  stopOn: text('stop_on'),
  createdAt: createdAt(),
})

export const dispatchStops = sqliteTable(
  'dispatch_stops',
  {
    dispatchId: text('dispatch_id').notNull().references(() => dispatches.id),
    position: integer('position').notNull(),
    locationId: text('location_id').notNull().references(() => locations.id),
    kind: text('kind').notNull(),
    orderId: text('order_id').references(() => orders.id),
  },
  (t) => [primaryKey({ columns: [t.dispatchId, t.position] })],
)

// 0023: the empty drive before a trip
export const dispatchDeadMiles = sqliteTable('dispatch_dead_miles', {
  dispatchId: text('dispatch_id').primaryKey().references(() => dispatches.id),
  prevDispatchId: text('prev_dispatch_id').references(() => dispatches.id),
  unitId: text('unit_id').notNull().references(() => units.id),
  fromLocationId: text('from_location_id').references(() => locations.id),
  toLocationId: text('to_location_id').notNull().references(() => locations.id),
  km: real('km'),
  provider: text('provider'),
  source: text('source', { enum: ['auto', 'typed', 'none'] }).notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: updatedAt(),
})

// 0011: morning fuel-stop price lists
export const fuelPriceUploads = sqliteTable('fuel_price_uploads', {
  id: text('id').primaryKey(),
  filename: text('filename').notNull(),
  sha256: text('sha256').notNull(),
  network: text('network'),
  asOf: text('as_of'),
  account: text('account'),
  productLabel: text('product_label'),
  currency: text('currency'),
  unit: text('unit'),
  rowCount: integer('row_count').notNull().default(0),
  status: text('status').notNull(),
  error: text('error'),
  r2Key: text('r2_key'),
  createdAt: createdAt(),
})

export const fuelPriceSites = sqliteTable(
  'fuel_price_sites',
  {
    id: text('id').primaryKey(),
    network: text('network').notNull(),
    siteKey: text('site_key').notNull(),
    name: text('name').notNull(),
    region: text('region').notNull(),
    city: text('city'),
    storeNo: text('store_no'),
    locType: text('loc_type'),
    pinned: integer('pinned').notNull().default(0),
    note: text('note'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('fuel_price_sites_network_key').on(t.network, t.siteKey)],
)

export const fuelPriceQuotes = sqliteTable(
  'fuel_price_quotes',
  {
    id: text('id').primaryKey(),
    siteId: text('site_id')
      .notNull()
      .references(() => fuelPriceSites.id),
    uploadId: text('upload_id')
      .notNull()
      .references(() => fuelPriceUploads.id),
    asOf: text('as_of').notNull(),
    product: text('product').notNull(),
    currency: text('currency').notNull(),
    unit: text('unit').notNull(),
    priceMicro: integer('price_micro').notNull(),
    baseMicro: integer('base_micro'),
    taxMicro: integer('tax_micro'),
    retailMicro: integer('retail_micro'),
    savingsMicro: integer('savings_micro'),
    totalMicro: integer('total_micro'),
    defMicro: integer('def_micro'),
    gstMicro: integer('gst_micro'),
    pstMicro: integer('pst_micro'),
    createdAt: createdAt(),
  },
  (t) => [unique('fuel_price_quotes_day').on(t.siteId, t.asOf, t.product)],
)

export const routeCache = sqliteTable('route_cache', {
  key: text('key').primaryKey(),
  km: integer('km').notNull(),
  minutes: integer('minutes'),
  line: text('line').notNull(),
  provider: text('provider').notNull(),
  fetchedAt: text('fetched_at').notNull().default(nowIso),
})

// ---------------------------------------------------------------- fuel purchases (weekly Petro-Pass file)

export const fuelUploads = sqliteTable('fuel_uploads', {
  id: text('id').primaryKey(),
  filename: text('filename').notNull(),
  sha256: text('sha256').notNull(),
  r2Key: text('r2_key'),
  account: text('account'),
  periodFrom: text('period_from'),
  periodTo: text('period_to'),
  rowCount: integer('row_count').notNull().default(0),
  newCount: integer('new_count').notNull().default(0),
  duplicateCount: integer('duplicate_count').notNull().default(0),
  status: text('status', { enum: ['applied', 'empty', 'failed', 'skipped'] }).notNull(),
  error: text('error'),
  createdAt: createdAt(),
})

export const fuelCards = sqliteTable('fuel_cards', {
  card: text('card').primaryKey(),
  unitId: text('unit_id').references(() => units.id),
  note: text('note'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  cancelledOn: text('cancelled_on'),
})

export const fuelPurchases = sqliteTable('fuel_purchases', {
  id: text('id').primaryKey(),
  uploadId: text('upload_id').notNull().references(() => fuelUploads.id),
  card: text('card').notNull(),
  unitId: text('unit_id').references(() => units.id),
  purchasedAt: text('purchased_at').notNull(),
  localDate: text('local_date').notNull(),
  localTime: text('local_time'),
  station: text('station').notNull(),
  city: text('city').notNull(),
  region: text('region').notNull(),
  country: text('country', { enum: ['CA', 'US'] }).notNull(),
  productRaw: text('product_raw').notNull(),
  kind: text('kind', { enum: ['diesel', 'def', 'gasoline', 'other'] }).notNull(),
  litres: real('litres').notNull(),
  grossMinor: integer('gross_minor').notNull(),
  discountMinor: integer('discount_minor').notNull().default(0),
  gstMinor: integer('gst_minor').notNull().default(0),
  pstMinor: integer('pst_minor').notNull().default(0),
  odometerRaw: text('odometer_raw'),
  miscRaw: text('misc_raw'),
  driverRaw: text('driver_raw'),
  tripId: text('trip_id'),
  tripLineId: text('trip_line_id'),
  checkStatus: text('check_status'),
  dedupeKey: text('dedupe_key').notNull(),
  documentId: text('document_id').references(() => documents.id),
  ...money(),
  ...review(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

// ---------------------------------------------------------------- trips (envelopes)

export const trips = sqliteTable('trips', {
  id: text('id').primaryKey(),
  unitId: text('unit_id').references(() => units.id),
  rawUnitText: text('raw_unit_text').notNull().default(''),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  startAt: text('start_at').notNull(),
  endAt: text('end_at').notNull(),
  odometerStartKm: integer('odometer_start_km'),
  odometerEndKm: integer('odometer_end_km'),
  personalKm: integer('personal_km').notNull().default(0),
  rateMinorPerMile: integer('rate_minor_per_mile'),
  samsaraKm: real('samsara_km'),
  documentId: text('document_id').references(() => documents.id),
  ...review(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const tripNumbers = sqliteTable(
  'trip_numbers',
  {
    tripId: text('trip_id').notNull().references(() => trips.id),
    position: integer('position').notNull(),
    number: text('number').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tripId, t.position] })],
)

export const tripDrivers = sqliteTable(
  'trip_drivers',
  {
    tripId: text('trip_id').notNull().references(() => trips.id),
    position: integer('position').notNull(),
    driverId: text('driver_id').references(() => drivers.id),
    readText: text('read_text'),
    confidence: real('confidence'),
  },
  (t) => [primaryKey({ columns: [t.tripId, t.position] })],
)

export const tripDispatches = sqliteTable(
  'trip_dispatches',
  {
    tripId: text('trip_id').notNull().references(() => trips.id),
    dispatchId: text('dispatch_id').notNull().unique().references(() => dispatches.id),
    linkedBy: text('linked_by', { enum: ['trip_number', 'confirmed'] }).notNull().default('trip_number'),
  },
  (t) => [primaryKey({ columns: [t.tripId, t.dispatchId] })],
)

export const tripFuelLines = sqliteTable('trip_fuel_lines', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  position: integer('position').notNull(),
  kind: text('kind').notNull(),
  lineDate: text('line_date').notNull(),
  at: text('at').notNull(),
  station: text('station').notNull().default(''),
  city: text('city').notNull().default(''),
  region: text('region').notNull().default(''),
  qty: real('qty').notNull(),
  qtyUnit: text('qty_unit', { enum: ['L', 'gal'] }).notNull(),
  lat: real('lat').notNull().default(0),
  lon: real('lon').notNull().default(0),
})

export const tripStops = sqliteTable('trip_stops', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  position: integer('position').notNull(),
  stopDate: text('stop_date').notNull(),
  city: text('city').notNull().default(''),
  region: text('region').notNull().default(''),
  customer: text('customer').notNull().default(''),
  trailerId: text('trailer_id').references(() => units.id),
  rawTrailerText: text('raw_trailer_text').notNull().default(''),
  marks: text('marks').notNull().default('[]'),
})

export const tripExpenses = sqliteTable('trip_expenses', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  position: integer('position').notNull(),
  expenseDate: text('expense_date').notNull(),
  rawUnitText: text('raw_unit_text').notNull().default(''),
  description: text('description').notNull().default(''),
  category: text('category', { enum: ['border', 'toll', 'scale', 'other'] }).notNull().default('other'),
  cadWrittenMinor: integer('cad_written_minor'),
  usdWrittenMinor: integer('usd_written_minor'),
  location: text('location').notNull().default(''),
  ...money(),
})

export const tripExpenseUnits = sqliteTable(
  'trip_expense_units',
  {
    expenseId: text('expense_id').notNull().references(() => tripExpenses.id),
    unitId: text('unit_id').notNull().references(() => units.id),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.expenseId, t.unitId] })],
)

export const tripLayovers = sqliteTable('trip_layovers', {
  id: text('id').primaryKey(),
  tripId: text('trip_id').notNull().references(() => trips.id),
  position: integer('position').notNull(),
  fromDate: text('from_date').notNull(),
  toDate: text('to_date').notNull(),
  location: text('location').notNull().default(''),
})

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: updatedAt(),
})

export const fuelStations = sqliteTable('fuel_stations', {
  key: text('key').primaryKey(),
  address: text('address').notNull(),
  city: text('city').notNull(),
  region: text('region').notNull(),
  lat: real('lat').notNull(),
  lon: real('lon').notNull(),
  precision: text('precision').notNull(),
  createdAt: createdAt(),
})

/** Every table, keyed by SQL name. Used by the parity test. */
export const allTables = {
  units,
  unit_aliases: unitAliases,
  drivers,
  mechanics,
  driver_aliases: driverAliases,
  vendors,
  vendor_aliases: vendorAliases,
  fx_rates: fxRates,
  documents,
  document_pages: documentPages,
  capture_limits: captureLimits,
  capture_batches: captureBatches,
  telegram_updates: telegramUpdates,
  telegram_sessions: telegramSessions,
  extractions,
  field_corrections: fieldCorrections,
  work_orders: workOrders,
  work_order_units: workOrderUnits,
  purchase_orders: purchaseOrders,
  purchase_order_lines: purchaseOrderLines,
  meter_readings: meterReadings,
  import_batches: importBatches,
  import_rows: importRows,
  data_flags: dataFlags,
  unit_live: unitLive,
  unit_telematics_daily: unitTelematicsDaily,
  unit_jurisdiction_monthly: unitJurisdictionMonthly,
  driver_vehicle_assignments: driverVehicleAssignments,
  samsara_vehicle_matches: samsaraVehicleMatches,
  samsara_sync_runs: samsaraSyncRuns,
  change_log: changeLog,
  customers,
  locations,
  ports_of_entry: portsOfEntry,
  dispatches,
  dispatch_edits: dispatchEdits,
  route_cache: routeCache,
  fuel_price_uploads: fuelPriceUploads,
  fuel_price_sites: fuelPriceSites,
  fuel_price_quotes: fuelPriceQuotes,
  fuel_uploads: fuelUploads,
  fuel_cards: fuelCards,
  fuel_purchases: fuelPurchases,
  trips,
  trip_numbers: tripNumbers,
  trip_drivers: tripDrivers,
  trip_dispatches: tripDispatches,
  trip_fuel_lines: tripFuelLines,
  trip_stops: tripStops,
  trip_expenses: tripExpenses,
  trip_expense_units: tripExpenseUnits,
  trip_layovers: tripLayovers,
  app_settings: appSettings,
  fuel_stations: fuelStations,
  orders,
  order_customers: orderCustomers,
  order_trips: orderTrips,
  dispatch_charges: dispatchCharges,
  order_edits: orderEdits,
  order_stops: orderStops,
  dispatch_stops: dispatchStops,
  dispatch_dead_miles: dispatchDeadMiles,
} as const
