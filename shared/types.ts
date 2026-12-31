import type { VolumeUnit } from './units'

// API contract shared by the Worker and the SPA.

export type ReviewStatus = 'draft' | 'needs_review' | 'approved'
export type Currency = 'CAD' | 'USD'
export type UnitKind = 'truck' | 'trailer'
export type Ownership = 'owned' | 'leased' | 'owner_operator'
export type DocStatus = 'received' | 'extracting' | 'needs_review' | 'approved' | 'rejected' | 'failed'
export type DocType = 'work_order' | 'purchase_order' | 'trip_sheet' | 'fuel_receipt'
export type SourceChannel = 'telegram' | 'web' | 'manual' | 'excel_import'
export type Severity = 'info' | 'warning' | 'error'
export type ChargeTarget = 'unit' | 'shop' | 'stock' | 'other'
export type PoStatus = 'issued' | 'filled' | 'void'
export type PaymentStatus = 'unknown' | 'due' | 'paid'
export type Ledger = 'main' | 'extras'

/** The money column block shared by every record table (see 0001_init.sql). */
export interface Money {
  amountOriginalMinor: number | null
  currencyOriginal: Currency | null
  currencySource: 'explicit' | 'assumed' | null
  amountCadMinor: number | null
  /** CAD per 1 USD, x 1,000,000. */
  fxRateMicro: number | null
  fxRateDate: string | null
  fxProvisional: boolean
}

export interface UnitRef {
  id: string
  unitNumber: string
  kind: UnitKind
}

export interface Unit extends UnitRef {
  unitType: string | null
  plate: string | null
  province: string | null
  vin: string | null
  modelYear: number | null
  make: string | null
  ownership: Ownership | null
  status: 'active' | 'inactive' | 'sold'
  /** Date the unit was retired (sold or taken out of service); its number is then free to reuse. */
  activeTo: string | null
  retiredNote: string | null
  /** Latest "Safety due" from work orders (not yet a schema column). */
  safetyDue: string | null
  latestOdometerKm: number | null
  spendCadMinor: number
  openFlags: number
  /** Fuel tank capacity for the fuel checks; looked up (estimated) until calibrated from fills vs Samsara. */
  tankLitres: number | null
  tankSource: 'estimated' | 'measured' | null
}

export interface Driver {
  id: string
  name: string
  phone: string | null
  status: 'active' | 'inactive'
  /** Pay per odometer mile, CAD minor units, set by the office. No default; not yet applied to trips. */
  payPerMileMinor: number | null
  /** Employee or owner-operator; null until the office sets it. */
  employment?: Employment | null
  /** Other spellings seen on paper that the office approved for this driver. */
  aliases?: string[]
}

/** An in-house mechanic: a work order's "By" can name one of these instead of an outside shop. */
export interface Mechanic {
  id: string
  name: string
  status: 'active' | 'inactive'
}

export interface Vendor {
  id: string
  canonicalName: string
  category: string | null
  aliases: string[]
  poCount: number
  spendCadMinor: number
}

export interface VendorCluster {
  id: string
  suggestedName: string
  category: string | null
  members: { raw: string; count: number; include: boolean }[]
  confidence: number
  status: 'pending' | 'accepted' | 'split'
}

/** Which paper the work order came from: the truck repair sheet, the trailer inspection sheet, or Excel history. */
export type WorkOrderTemplate = 'repair' | 'trailer_inspection' | 'legacy'
/** ✓ good, ✗ needs attention, or left blank. */
export type CheckState = 'good' | 'attention' | null

export interface InspectionCheck {
  key: string
  label: string
  state: CheckState
  note: string
}

/** One row of "Work performed": task / description and parts used. */
export interface WorkLine {
  task: string
  partsUsed: string
}

/** The trailer inspection sheet. Measurements stay as written (strings); code reads the numbers for highlighting. */
export interface TrailerInspection {
  reeferHours: string
  coolant: string
  oilAdded: string
  safetyExpiry: string | null
  reefer: InspectionCheck[]
  exterior: InspectionCheck[]
  undercarriage: InspectionCheck[]
  reeferOilChange: { done: boolean | null; lastDone: string; dueAt: string; airFilter: string; oilFilter: string; fuelFilter: string; litresUsed: string }
  /** Tread depth per position (LFO … RRI), in 32nds. */
  treadDepth: Record<string, string>
  treadComments: string
  /** Brake thickness in 32nds. */
  brakes: Record<'front' | 'middle' | 'rear', { lhs: string; rhs: string }>
  psi: { lhs: string; rhs: string }
  partsUsed: string[]
  comments: string
}

export interface WorkOrder {
  id: string
  legacyNumber: string | null
  openedOn: string | null
  units: UnitRef[]
  /** "Trucks/ Trailer" cell as written ("7021,23,19"). */
  rawUnitText: string | null
  repairsText: string | null
  /** Part numbers written on the work order ("10000001 x2, ABC1234"); "Create PO" orders them. */
  partsUsed: string | null
  performedByText: string | null
  vendorId: string | null
  vendorName: string | null
  invoiceNumber: string | null
  odometer: number | null
  odometerUnit: 'km' | 'mi' | null
  safetyDue: string | null
  money: Money
  reviewStatus: ReviewStatus
  documentId: string | null
  openFlags: number
  purchaseOrderIds: string[]
  template: WorkOrderTemplate
  /** Vehicle block as written on the repair sheet (checked against the unit's VIN and plate). */
  vehicle: { makeModelYear: string | null; plate: string | null; vin: string | null }
  /** "Inspected by" (repair sheet) or "Mechanic" (trailer sheet). */
  inspectedBy: string | null
  lines: WorkLine[]
  inspection: TrailerInspection | null
  /** Items marked ✗ or under the minimums (trailer inspections). */
  attention: string[]
}

export interface PurchaseOrder {
  id: string
  ledger: Ledger
  poNumber: string | null
  poDate: string | null
  chargeTarget: ChargeTarget
  unit: UnitRef | null
  rawUnitText: string | null
  vendorId: string | null
  vendorName: string | null
  rawVendorText: string | null
  category: string | null
  description: string | null
  invoiceNumber: string | null
  workOrderId: string | null
  poStatus: PoStatus
  paymentStatus: PaymentStatus
  paymentMethod: string | null
  processed: boolean
  money: Money
  reviewStatus: ReviewStatus
  documentId: string | null
  openFlags: number
  /** Part lines (part number, qty, price). New POs from a work order have them; Excel history leaves them empty. */
  lines: PoLine[]
}

export interface PoLine {
  id: string
  partNumber: string | null
  description: string | null
  quantity: number
  /** Price per unit as on the invoice, in the PO's currency; null until the bill arrives. */
  unitPriceMinor: number | null
}

/** An existing PO that may belong to a work order (same unit, near date, same shop or part number); a person links it. */
export interface PoSuggestion {
  po: PurchaseOrder
  reasons: string[]
}

/** One supplier's share of a work order's parts: becomes one PO (POST /api/work-orders/:id/purchase-orders). */
export interface PoFromWorkOrderGroup {
  /** Supplier as typed or picked; empty = not picked yet (the PO is still made, with no supplier). */
  vendor: string
  lines: { partNumber: string | null; description: string | null; quantity: number }[]
}

export interface DataFlag {
  id: string
  recordTable: string
  recordId: string
  recordLabel: string
  field: string | null
  rule: string
  severity: Severity
  status: 'open' | 'resolved' | 'dismissed'
  detail: string | null
  createdAt: string
  /** Machine evidence behind a verification flag (e.g. Samsara odometer range). */
  evidence?: Record<string, unknown> | null
}

export interface DocumentSummary {
  id: string
  docType: DocType
  sourceChannel: SourceChannel
  status: DocStatus
  originalFilename: string | null
  submittedBy: string | null
  createdAt: string
  recordTable: 'work_orders' | 'purchase_orders' | 'trips' | null
  recordId: string | null
  recordLabel: string | null
  openFlags: number
  lowConfidenceFields: number
  /** Stored but not read: the month's scan limit for this document type was reached. */
  heldReason: 'monthly_limit' | null
  /** An earlier document this one probably repeats (same paper sent twice). */
  duplicateOf: { documentId: string | null; label: string } | null
}

/** Scans (photos read by the model) this month against the plan's limits. Manual entry never counts. */
export interface ScanUsage {
  month: string
  resetsOn: string
  tripSheets: { used: number; limit: number }
  workOrders: { used: number; limit: number }
  /** Photos kept but not read because a limit was reached. */
  held: number
}

export type FieldKind = 'text' | 'longtext' | 'date' | 'money' | 'number' | 'units' | 'vendor' | 'select'

export interface ReviewField {
  key: string
  label: string
  kind: FieldKind
  value: string
  /** Exactly what the model returned, for the "extracted" tooltip. */
  extracted: string | null
  confidence: number | null
  options?: string[]
}

export interface DocumentDetail extends DocumentSummary {
  imageUrl: string | null
  /** Second photo (a trip envelope's back). */
  backImageUrl: string | null
  /** Trip sheets review a structured record instead of flat fields. */
  trip?: Trip
  /** Model confidence per trip path ("odometerEndKm", "fuel.2.qty", "stops.0.trailer"). */
  tripConfidence?: Record<string, number>
  /** What the model read per trip path, so a matched value can show "read as …". */
  tripRead?: Record<string, string | null>
  /** Work orders on the paper templates review a structured record too. */
  workOrder?: WorkOrder
  /** Confidence and what was read per work-order path ("vin", "lines.2.task", "inspection.exterior.abs"). */
  recordConfidence?: Record<string, number>
  recordRead?: Record<string, string | null>
  model: string | null
  fields: ReviewField[]
  flags: DataFlag[]
  /** Next and previous documents in the review queue. */
  nextId: string | null
  prevId: string | null
}

export interface AttentionItem {
  id: string
  rule: string
  severity: Severity
  title: string
  detail: string
  /** Router path and search to open the record. */
  to: string
  params?: Record<string, string>
  search?: Record<string, string>
  count?: number
}

export interface MetricValue {
  id: string
  value: number | null
  previous: number | null
  /** Short trend for the sparkline (oldest first). */
  trend: number[]
  trendLabels: string[]
  /** Rows the number is computed from, for "approved only · N drafts excluded". */
  approvedRows: number
  excludedRows: number
  /** Set when there is no number yet and why (for example, no approved trip sheets). The card shows it in place of the change line. */
  note?: string
}

export interface BooksHealth {
  verifiedShare: number
  openFlags: number
  byType: {
    recordType: string
    label: string
    approved: number
    needsReview: number
    draft: number
    /** For records with no approval step: shown in place of the approved share. */
    note?: string
  }[]
  flagsByRule: { rule: string; label: string; severity: Severity; open: number }[]
  importRows: { status: 'imported' | 'needs_review' | 'skipped'; count: number }[]
}

export interface MonthPoint {
  month: string // YYYY-MM
  values: Record<string, number>
}

export interface FleetAnalytics {
  segments: { key: string; label: string; units: number; spendCadMinor: number; perUnitCadMinor: number }[]
  ranking: {
    unit: UnitRef
    ownership: Ownership | null
    spendCadMinor: number
    workOrders: number
    costPerKmCadMinor: number | null
  }[]
  trend: MonthPoint[]
  categories: { key: string; label: string; spendCadMinor: number }[]
  fuel: { available: boolean; targetKmPerL: number }
}

export interface UnitProfile {
  unit: Unit
  spendByMonth: MonthPoint[]
  spendByCategory: { key: string; label: string; spendCadMinor: number }[]
  workOrders: WorkOrder[]
  purchaseOrders: PurchaseOrder[]
  meterReadings: { id: string; readAt: string; value: number; unit: string; meterType: string; source: string }[]
  flags: DataFlag[]
}

export interface FxLatest {
  rateDate: string
  rateMicro: number
  provisional: boolean
  lastSyncAt: string
  series: { date: string; rateMicro: number }[]
}

export interface SearchHit {
  type: 'unit' | 'trip' | 'driver' | 'work_order' | 'purchase_order' | 'vendor' | 'mechanic' | 'fuel_purchase' | 'document'
  id: string
  label: string
  sub: string
  to: string
  params?: Record<string, string>
  /** Page search, e.g. { focus: id } to open a grid on that row. */
  search?: Record<string, string>
}

export interface GridEdit {
  field: string
  value: string | null
}

// ------------------------------------------------------------------ trips, fuel, monthly report

export type FuelKind = 'diesel' | 'reefer' | 'def'
export type StopMark = 'empty' | 'loaded' | 'border' | 'live_load' | 'live_unload' | 'hook' | 'drop' | 'switch'
export type ExpenseCategory = 'border' | 'toll' | 'scale' | 'other'
export type SamsaraCheckStatus = 'match' | 'mismatch' | 'no_data'

export interface TripFuelLine {
  id: string
  kind: FuelKind
  date: string
  station: string
  city: string
  /** Province / state code. */
  region: string
  /** Quantity exactly as written, with the unit written beside it (gal at US stops, L in Canada). */
  qty: number
  qtyUnit: VolumeUnit
  /** Converted in code. */
  litres: number
  /** Matched Petro-Pass transaction. */
  purchaseId: string | null
}

export interface TripStop {
  id: string
  date: string
  city: string
  region: string
  customer: string
  trailer: UnitRef | null
  /** Trailer number as written ("R5020"); kept when it does not resolve. */
  rawTrailerText: string
  marks: StopMark[]
}

export interface TripExpense {
  id: string
  date: string
  units: UnitRef[]
  rawUnitText: string
  description: string
  category: ExpenseCategory
  /** Amounts as the driver wrote them; `money` is the converted, frozen value used in reports. */
  cadWrittenMinor: number | null
  usdWrittenMinor: number | null
  money: Money
  location: string
}

export interface TripLayover {
  id: string
  from: string
  to: string
  location: string
}

/** A dispatch (load) carried on this envelope. Earnings come from its price, not a rate typed at review. */
export interface TripLoad {
  dispatchId: string
  /** The dispatch's trip number, which the driver writes on the envelope. */
  number: string
  customer: { id: string; name: string }
  from: string
  to: string
  pickupOn: string
  deliveryOn: string | null
  rate: Money
  plannedMiles: number | null
  /** The driver pay set on the dispatch (planned miles), CAD; null until dispatch sets it. */
  driverPay: DriverPay | null
  /** The planned empty drive to this load's start; null when there is none. */
  deadRun: { from: string; to: string; miles: number } | null
  /** 'trip_number': the number on the envelope matches; 'confirmed': linked by a person at review. */
  linkedBy: 'trip_number' | 'confirmed'
}

/** A dispatch that might belong on this envelope, best first. */
export interface LoadSuggestion extends Omit<TripLoad, 'linkedBy'> {
  unit: UnitRef | null
  driver: string | null
  /** 1 = same trip number; lower = matched on truck, dates, driver and stops. */
  score: number
  reason: string
}

/**
 * One leg of an envelope: a loaded leg per linked dispatch, plus the empty miles. Diesel and DEF are split by miles
 * (`fuelBasis`) until Samsara per-leg litres are available; reefer fuel and expenses go to the leg on their date.
 */
export interface TripLegView {
  kind: 'loaded' | 'empty'
  dispatchId: string | null
  number: string | null
  customer: string | null
  from: string | null
  to: string | null
  miles: number
  revenueCadMinor: number | null
  dieselL: number
  defL: number
  /** Diesel + DEF, CAD. */
  fuelCadMinor: number
  reeferL: number
  reeferCadMinor: number
  tollsCadMinor: number
  otherCadMinor: number
  /** Loaded leg: the dispatch's driver pay. Empty leg: empty miles × the driver's per-mile rate. Null when not known. */
  driverPayCadMinor: number | null
  /** Revenue − fuel − reefer − tolls − other − driver pay − dead miles; the empty leg's is the cost no load carries, negative. */
  marginCadMinor: number
  fuelBasis: 'miles'
  /** Empty leg: the planned drives between loads behind these miles, at most the leg's miles. The rest is other empty miles. */
  runs: { dispatchId: string; number: string; from: string; to: string; miles: number; costCadMinor: number }[]
  /**
   * Fuel and driver pay of the dead miles driven to this load, taken off its margin. On the empty leg: the part charged to
   * loads that way (its miles, fuel and pay stay listed there; its margin is only the empty miles no load carries).
   */
  deadMilesCadMinor: number
  /** The driver pay in deadMilesCadMinor; the rest is fuel. */
  deadMilesPayCadMinor: number
}

/**
 * Driver pay for an envelope (decided 2026-10-16): each load's pay as set on its dispatch (planned miles, or flat), plus
 * the empty miles at the driver's per-mile rate from the driver list. Team trips: how pay splits between the two drivers
 * is still open, so the total is shown but not assigned to either driver.
 */
export interface TripDriverPay {
  /** Loads + empty miles. Null when no part of it is known. */
  totalCadMinor: number | null
  loadsCadMinor: number
  emptyMiles: number
  /** Null when the driver has no rate on the driver list. */
  emptyCadMinor: number | null
  emptyRateMinor: number | null
  /** Trip numbers of linked loads whose dispatch has no driver pay yet. */
  loadsWithoutPay: string[]
  teamTrip: boolean
  /** Team trips: the total split equally between the drivers (each gets half of two). Null on a solo trip or an unknown total. */
  perDriverCadMinor: number | null
}

export interface TripSamsaraCheck {
  status: SamsaraCheckStatus
  samsaraKm: number | null
  detail: string | null
}

/** A driver on a trip sheet. Team trips have two. `id` is null when the name matches nobody on the driver list. */
export interface TripDriver {
  id: string | null
  name: string
  /** What the paper said, when it was read from a photo. */
  read: string | null
  /** How sure the read + match is (model confidence × list match). */
  confidence: number | null
}

export interface Trip {
  id: string
  tripNumbers: string[]
  unit: UnitRef | null
  rawUnitText: string
  /** One or two drivers (team trips). Driver pay is not calculated until the rule is set. */
  drivers: TripDriver[]
  startDate: string
  endDate: string
  odometerStartKm: number | null
  odometerEndKm: number | null
  /** End minus start, in code. */
  km: number | null
  personalKm: number
  miles: number | null
  /** Only when no dispatch is linked: a rate per mile typed at review. */
  rateMinorPerMile: number | null
  /** Dispatches carried on this envelope; their prices are the earnings. */
  loads: TripLoad[]
  legs: TripLegView[]
  /** Set when the loads' planned miles were more than the odometer and were scaled down to fit. */
  legsNote: string | null
  earningsCadMinor: number | null
  /** What the driver is paid for this run, from the linked dispatches plus the empty miles. */
  driverPay: TripDriverPay
  fuel: TripFuelLine[]
  stops: TripStop[]
  expenses: TripExpense[]
  layovers: TripLayover[]
  trailers: UnitRef[]
  totals: {
    dieselL: number
    reeferL: number
    defL: number
    /** From matched Petro-Pass purchases, CAD. */
    fuelCadMinor: number
    tollsCadMinor: number
    otherCadMinor: number
    kmPerL: number | null
  }
  samsara: TripSamsaraCheck
  reviewStatus: ReviewStatus
  documentId: string | null
  openFlags: number
}

/** Edit one header field, or replace one list of lines. */
export type TripEdit =
  | { field: string; value: string | null }
  | { section: 'fuel' | 'stops' | 'expenses' | 'layovers' | 'drivers'; lines: unknown[] }
  /** The dispatch ids carried on the envelope. */
  | { section: 'loads'; lines: string[] }

/** `no_unit`: the card is not in the card list yet. `no_trip`: waiting for the trip sheet that will pick the purchase up. */
export type FuelCheck = 'matched' | 'no_trip_line' | 'far_from_truck' | 'duplicate' | 'no_trip' | 'no_unit'

/** What a purchase was: the trip sheet's kinds, plus gasoline for the odd pickup fill. */
export type FuelPurchaseProduct = FuelKind | 'gasoline' | 'other'

export interface FuelPurchase {
  id: string
  /** Transaction time, ISO. */
  at: string
  unit: UnitRef | null
  card: string
  station: string
  city: string
  region: string
  product: FuelPurchaseProduct
  litres: number
  /** Price per litre in the original currency, minor units. */
  unitPriceMinor: number
  money: Money
  tripId: string | null
  tripLabel: string | null
  check: FuelCheck
  checkDetail: string | null
  reportId: string
}

export interface FuelReport {
  id: string
  receivedAt: string
  filename: string
  /** Purchases in the file. */
  rows: number
  duplicates: number
  status: 'ok' | 'error'
  /** Purchases this upload added (live data only). */
  added?: number
  /** First and last purchase date in the file (live data only). */
  periodFrom?: string | null
  periodTo?: string | null
}

export interface FuelSyncStatus {
  /** Where reports are emailed; null when the file is uploaded by hand. */
  inbox: string | null
  lastReportAt: string | null
  /** Days since the last report (calendar days since the weekly upload); drives the amber / red chip. */
  staleDays: number
  /** The report arrives weekly: warn after this many days. Absent = daily. */
  weekly?: boolean
  reports: FuelReport[]
  issues: Record<FuelCheck, number>
}

/** What one uploaded file did. `skipped` = the same file again. */
export interface FuelUploadResult {
  filename: string
  status: 'applied' | 'empty' | 'failed' | 'skipped'
  account: string | null
  periodFrom: string | null
  periodTo: string | null
  rowCount: number
  newCount: number
  duplicateCount: number
  /** New purchases whose card is not in the card list yet. */
  unassignedCount: number
  problems: string[]
  /** Lines in the file that are not fuel, not saved: "GROCY $6.34 on card 0013, 2026-10-05". */
  notFuel: string[]
  error: string | null
}

/** One fuel card: which truck it is in, and what has been bought on it. */
export interface FuelCardRow {
  card: string
  unit: UnitRef | null
  note: string | null
  /** Lost or replaced: cancelled from this day (YYYY-MM-DD). Purchases on or after it are flagged. */
  cancelledOn: string | null
  purchases: number
  litres: number
  cadMinor: number
  lastOn: string | null
}

export interface MonthlyAmounts {
  km: number
  miles: number
  earningsCadMinor: number
  fuelL: number
  defL: number
  reeferL: number
  fuelCadMinor: number
  tollsCadMinor: number
  otherCadMinor: number
  driverPayCadMinor: number
}

export interface MonthlyTripRow extends MonthlyAmounts {
  tripId: string
  documentId: string | null
  startDate: string
  endDate: string
  tripNumbers: string[]
  startKm: number | null
  endKm: number | null
  /** For trailer reports: the truck that pulled it. */
  truck: UnitRef | null
  samsara: SamsaraCheckStatus
  reviewStatus: ReviewStatus
  openFlags: number
}

/**
 * How a truck's miles were driven, from approved trip sheets (whole miles; the four parts add up to `miles`).
 * Loaded = the linked loads' planned route miles; dead = planned drives between loads the odometer shows; the rest is empty.
 */
export interface MilesSplit {
  miles: number
  loaded: number
  dead: number
  otherEmpty: number
  /** Miles of sheets with a load missing (no dispatch linked), so they can't be called loaded or empty. */
  notLinked: number
  /** Approved sheets counted, and those left out because they have no odometer. */
  sheets: number
  noOdometer: number
}

export interface UnitMilesSplit extends MilesSplit {
  unit: UnitRef
}

/** Loaded vs dead miles per truck for a date range (trip sheets by end date), emptiest truck first. */
export interface FleetMilesSplit {
  from: string
  to: string
  rows: UnitMilesSplit[]
  total: MilesSplit
}

export interface UnitMonthlyReport {
  unit: UnitRef
  month: string
  /** Months with any trip or spend for this unit, newest first. */
  months: string[]
  rows: MonthlyTripRow[]
  /** Trips in the month left out because they are not approved yet. */
  excludedTrips: number
  totals: MonthlyAmounts & {
    earningsPerMileMinor: number | null
    fuelPerMileMinor: number | null
    kmPerL: number | null
  }
  costs: {
    fuelCadMinor: number
    repairsCadMinor: number
    tollsCadMinor: number
    otherCadMinor: number
    driverPayCadMinor: number
    totalCadMinor: number
    workOrders: number
    purchaseOrders: number
  }
  marginCadMinor: number | null
  costPerKmMinor: number | null
  samsaraKm: number | null
  /** Trucks: loaded vs dead miles of the month; null for trailers. */
  milesSplit: MilesSplit | null
  /** Trucks: dispatch vs envelopes for the month. Earnings only tie out when both lists are empty. */
  tieOut: {
    /** Trip numbers on this truck's approved envelopes with no dispatch (hauled, maybe never billed). */
    numbersWithoutDispatch: { number: string; tripId: string }[]
    /** Dispatches on this truck delivered over a week ago with no envelope linked. */
    dispatchesWithoutEnvelope: { id: string; number: string; customer: string; pickupOn: string }[]
  } | null
}

/** One month of a unit's monthly report, cut to a date range (a part month counts only the days inside the range). */
export interface UnitMonthPoint extends MonthlyAmounts {
  month: string
  /** The range covers only part of this month, or the month is not over yet. */
  partial: boolean
  trips: number
  repairsCadMinor: number
  totalCostCadMinor: number
  marginCadMinor: number | null
  samsaraKm: number | null
}

/** The unit page's month-by-month cards: one point per month the range touches, oldest first. */
export interface UnitMonthlySeries {
  from: string
  to: string
  points: UnitMonthPoint[]
}

export interface FleetMonthRow extends MonthlyAmounts {
  unit: UnitRef
  trips: number
  earningsPerMileMinor: number | null
  fuelPerMileMinor: number | null
  kmPerL: number | null
  repairsCadMinor: number
  totalCostCadMinor: number
  marginCadMinor: number | null
  costPerKmMinor: number | null
}

export interface FleetMonthly {
  month: string
  months: string[]
  rows: FleetMonthRow[]
}

/** Where trip numbers start: dispatch issues them, continuing the fleet's last number. */
/** The fleet fuel-efficiency target (km/L) the office sets in Settings, and the slider's range. */
export interface FuelTargetSetting {
  kmPerL: number
  default: number
  min: number
  max: number
  step: number
}

export interface TripNumberSettings {
  firstTripNumber: number | null
  lastIssued: number | null
  next: number
}

export interface Me {
  email: string
  /** Set on the public read-only demo. */
  demo?: boolean
}

// ------------------------------------------------------------------ Samsara / telematics

export interface UnitLive {
  unitId: string
  unitNumber: string
  kind: UnitKind
  observedAt: string
  latitude: number | null
  longitude: number | null
  place: string | null
  speedKph: number | null
  odometerKm: number | null
  engineHours: number | null
  fuelPercent: number | null
  engineState: string | null
  faultCodes: string[]
  /** Dash lamp from J1939: 'stop' (red), 'warning' (amber/protect) or none. Codes alone are often minor. */
  faultLamp: 'stop' | 'warning' | null
  /** No data for more than 24 h. */
  offline: boolean
}

export interface TelemetryTotals {
  distanceKm: number
  fuelLitres: number | null
  kmPerLitre: number | null
  idleHours: number | null
  runHours: number | null
  idleShare: number | null
}

export interface UnitTelemetry {
  unitId: string
  from: string
  to: string
  linked: boolean
  totals: TelemetryTotals
  daily: { day: string; distanceKm: number; fuelLitres: number | null; kmPerLitre: number | null; idleHours: number | null }[]
  jurisdictions: { jurisdiction: string; country: 'CA' | 'US' | 'MX'; km: number }[]
  drivers: { name: string; days: number }[]
  engineHours: number | null
  live: UnitLive | null
  targetKmPerLitre: number
}

export interface RouteTrip {
  start: string
  end: string | null
  startPlace: string | null
  endPlace: string | null
  startLat: number | null
  startLon: number | null
  endLat: number | null
  endLon: number | null
  distanceKm: number | null
}

export interface RouteFuelUp {
  at: string
  lat: number | null
  lon: number | null
  fromPercent: number
  toPercent: number
  litres: number | null
  /** Set when a fuel entry near this time was flagged by the verifier. */
  flag: string | null
}

export interface UnitRoute {
  unitId: string
  from: string
  to: string
  /** [lon, lat] pairs, simplified. */
  line: [number, number][]
  trips: RouteTrip[]
  stops: { lat: number; lon: number; start: string; end: string; minutes: number }[]
  fuelUps: RouteFuelUp[]
  distanceKm: number | null
  pointsRaw: number
}

export interface FleetTelematics {
  available: boolean
  targetKmPerLitre: number
  totals: TelemetryTotals
  units: { unit: UnitRef; distanceKm: number; fuelLitres: number | null; kmPerLitre: number | null; idleShare: number | null }[]
  countries: { country: 'CA' | 'US' | 'MX'; km: number }[]
  jurisdictions: { jurisdiction: string; country: 'CA' | 'US' | 'MX'; km: number }[]
}

export interface SamsaraRun {
  job: string
  status: 'running' | 'ok' | 'error'
  rows: number
  error: string | null
  startedAt: string
  finishedAt: string | null
}

export interface SamsaraStatus {
  configured: boolean
  baseUrl: string | null
  region: 'US' | 'CA' | 'EU' | null
  linkedUnits: number
  pendingMatches: number
  runs: SamsaraRun[]
}

export interface SamsaraMatch {
  samsaraVehicleId: string
  samsaraName: string | null
  vin: string | null
  plate: string | null
  make: string | null
  model: string | null
  modelYear: number | null
  proposedUnit: UnitRef | null
  rule: 'linked' | 'vin' | 'plate' | 'name' | 'none'
  status: 'pending' | 'confirmed' | 'skipped'
}

export const CANADIAN_JURISDICTIONS = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'] as const
export const MEXICAN_JURISDICTIONS = ['MX'] as const
export function countryOf(jurisdiction: string): 'CA' | 'US' | 'MX' {
  const j = jurisdiction.toUpperCase()
  if ((CANADIAN_JURISDICTIONS as readonly string[]).includes(j)) return 'CA'
  if (j === 'MX' || j.startsWith('MX')) return 'MX'
  return 'US'
}

// ------------------------------------------------------------------ dispatch (spec: dispatch-spec.md, 2026-10-09)
// One dispatch = one trip as planned by dispatch: one customer, one origin → destination, one rate.

/**
 * How a load is priced. Flat = one price for the load; per mile = price per mile × planned miles.
 * Stored as text and validated in code, so another method can be added later without a migration.
 */
export type RateType = 'flat' | 'per_mile'
export const RATE_TYPES: RateType[] = ['flat', 'per_mile']

/** The pricing as agreed. The total (Dispatch.rate) is always worked out from this in code (shared/dispatch.ts). */
export interface DispatchPricing {
  type: RateType
  /** Price for the load (flat) or per mile, minor units in the dispatch currency. */
  unitPriceMinor: number
  /** What the price was multiplied by: 1 for flat, planned miles for per mile. */
  quantity: number
}

export interface Customer {
  id: string
  name: string
  defaultCurrency: Currency
  /** How this customer usually pays; the form starts with it. */
  defaultRateType: RateType
  tripCount: number
  lastRunOn: string | null
}

/** A place, shared across customers. Created automatically when dispatch types a new address. */
export interface Location {
  id: string
  /** Warehouse or label ("Cold storage DC 4"). */
  label: string | null
  address: string
  city: string
  region: string
  country: 'CA' | 'US'
  lat: number
  lon: number
  /** Google place ID when the address was picked from address search (the only Google field we may keep). */
  placeId?: string | null
  /** How exact the map pin is: the building, the street, or just the city. */
  precision?: AddressPrecision
  /** Where the pin came from (sent when saving; kept as coord_source, not returned). */
  source?: PinSource
}

export type AddressPrecision = 'address' | 'street' | 'city'

/** A town to pin an address at when the address itself can't be found on the map (OpenStreetMap, via Photon). */
export interface TownOption {
  name: string
  region: string
  country: 'CA' | 'US'
  /** County or rural municipality, to tell same-named towns apart. */
  area: string | null
  lat: number
  lon: number
}

/** /api/places/resolve when the address can't be placed: what Google said, to fill the "nearby town" box. */
export interface NeedsTown {
  error: string
  needsTown: true
  address: string
  city: string | null
  region: string | null
  country: 'CA' | 'US' | null
  /** OpenStreetMap towns near the address, nearest first (empty when its location isn't known). */
  nearby: TownOption[]
}

/** One address suggestion while typing (Google Places Autocomplete). */
export interface AddressSuggestion {
  placeId: string
  /** The full address as shown and, once picked, as saved. */
  text: string
  main: string
  secondary: string
  /**
   * `address` and `town` can be picked as they are. A `business` only leads to its street address, which the person then
   * picks: the picked street address is what Google lets us keep, not its business listing.
   */
  kind: 'address' | 'town' | 'business'
  /** Full search results only: the address to search with next, so no second lookup is needed. Shown, never saved. */
  searchFor?: string
}

/** A picked address, ready to save as a Location: the address text as picked plus a pin we are allowed to keep. */
/** Where a pin came from (kept as locations.coord_source). */
export type PinSource = 'geocodio' | 'photon' | 'ors' | 'town'

export type ResolvedAddress = Omit<Location, 'id' | 'label'> & { placeId: string | null; precision: AddressPrecision; source?: PinSource }

export interface PortOfEntry {
  id: string
  name: string
  lat: number
  lon: number
}

export interface Dispatch {
  id: string
  /** The trip number (6412): issued by dispatch, written on the envelope by the driver. */
  number: string
  customer: { id: string; name: string }
  origin: Location
  destination: Location
  port: PortOfEntry | null
  /** Planned road distance; km is the stored base, miles are derived for display. */
  plannedKm: number | null
  /** The total for the load (unit price × quantity, worked out in code), with its CAD conversion. */
  rate: Money
  pricing: DispatchPricing
  driver: { id: string; name: string } | null
  /** What the driver is paid for this load (CAD). Null until dispatch sets it, often after the dispatch is saved. */
  driverPay: DriverPay | null
  unit: UnitRef | null
  pickupOn: string
  deliveryOn: string | null
  /** Trip envelopes this load is on (normally one). */
  tripSheetIds: string[]
  /** What actually happened, from the linked envelope's leg for this load. Null until an envelope is linked. */
  actual: DispatchActual | null
  /** The empty drive to this trip's start. Null when there is none; absent where it isn't loaded (lists). */
  deadMiles?: DeadMiles | null
  /** The orders this trip belongs to (normally one; several when a truck carries freight for more than one order). */
  orders?: { id: string; number: string | null }[]
  createdBy: string
  createdAt: string
  updatedBy: string
  updatedAt: string
}

/**
 * Dead miles before a trip: from where the truck's last trip ended to where this one starts (shared/deadMiles.ts). Their
 * fuel and driver pay come off this trip's margin; they are never part of its price share or its own driver pay.
 */
export interface DeadMiles {
  /** auto: worked out from the truck's last trip; typed: a person said where it came from; none: a person said there were none. */
  source: 'auto' | 'typed' | 'none'
  from: Location | null
  to: Location
  km: number | null
  miles: number
  /** Measured with the straight-line estimate, not a truck route. */
  estimated: boolean
  /** The trip the truck came from (automatic only). */
  prev: { id: string; number: string; endedOn: string } | null
  /** Estimated fuel, CAD; null when there is no recent fuel price. */
  fuelCadMinor: number | null
  /** Miles × the driver's rate on the Drivers page; null when there is no driver or rate. */
  driverPayCadMinor: number | null
}

export interface DeadMilesInput {
  source: DeadMiles['source']
  /** Where the truck came from; only with 'typed'. */
  fromId?: string | null
}

/** Driver pay on a dispatch, CAD: per mile × planned whole miles, or flat. The total is worked out in code. */
export interface DriverPay {
  type: RateType
  unitPriceMinor: number
  /** 1 for flat, planned whole miles for per mile. */
  quantity: number
  totalMinor: number
}

export interface DispatchActual {
  tripId: string
  tripLabel: string
  reviewStatus: ReviewStatus
  documentId: string | null
  /** Miles driven for this load (its leg of the envelope). */
  miles: number
  /** Diesel + DEF + reefer for the leg, CAD. */
  fuelCadMinor: number
  tollsOtherCadMinor: number
  /** Fuel and driver pay of the dead miles to this load, from the odometer; null when the envelope shows none. */
  deadMilesCadMinor: number | null
  /** The driver pay in it. */
  deadMilesPayCadMinor: number | null
  /** After dead miles. */
  marginCadMinor: number | null
}

export const DISPATCH_TRACKED_FIELDS = ['number', 'rate', 'currency', 'origin', 'destination', 'port', 'driver', 'driverPay', 'unit'] as const
export type DispatchTrackedField = (typeof DISPATCH_TRACKED_FIELDS)[number]

/** What the edit log can name: the tracked fields, plus stops and dead miles (logged where they are worked out). */
export type DispatchEditField = DispatchTrackedField | 'stops' | 'deadMiles'

export interface DispatchEdit {
  id: string
  dispatchId: string
  field: DispatchEditField
  oldValue: string | null
  newValue: string | null
  editedBy: string
  editedAt: string
}

export interface DispatchDetail extends Dispatch {
  edits: DispatchEdit[]
}

/** What the add/edit form sends. Money is integer minor units in the chosen currency. */
export interface DispatchInput {
  customerId: string
  originId: string
  destinationId: string
  portId: string | null
  rateType: RateType
  /** Price for the load (flat) or per mile. The total is worked out on save. */
  unitPriceMinor: number
  currency: Currency
  driverId: string | null
  /** Driver pay, CAD: per mile or flat. Left out or null = not set yet (it can be added later). */
  driverPayType?: RateType | null
  driverPayMinor?: number | null
  /** Also make this per-mile rate the driver's rate on the driver list, so new dispatches start from it. */
  saveDriverRate?: boolean
  unitId: string | null
  pickupOn: string
  deliveryOn: string | null
  /** The trip number as typed ("7123", "#7123"). Blank: a new dispatch gets the next number, an edit keeps its own. */
  tripNumber?: string | null
}

// ---------------------------------------------------------------- orders

export type Employment = 'employee' | 'owner_operator'

/** One customer on an order and what they pay. Same pricing and money block as a dispatch. */
export interface OrderCustomer {
  id: string
  customer: { id: string; name: string }
  pricing: DispatchPricing
  rate: Money
}

/** A cost dispatch knows about on a trip (yard handling, lumper, permit), or money billed on top (detention). */
export interface DispatchCharge {
  id: string
  dispatchId: string
  kind: 'cost' | 'money'
  label: string
  money: Money
}

/** Where a trip's fuel number comes from: the Petro-Pass purchases on its trip sheet, or an estimate before that. */
export type FuelSource = 'card' | 'estimate' | 'none'

/** A trip on an order with this order's part of its money (a trip on several orders is shared between them). */
export interface OrderTrip {
  dispatch: Dispatch
  position: number
  /** Share of the order price typed by dispatch, in basis points; null = by planned miles. */
  shareBp: number | null
  /** This trip's share of the order price, CAD. */
  shareCadMinor: number | null
  /** This order's part of the trip's extra money (detention billed…), CAD. */
  extraMoneyCadMinor: number
  driverPayCadMinor: number | null
  fuelCadMinor: number
  fuelSource: FuelSource
  tollsOtherCadMinor: number
  /** Extra costs dispatch added to the trip (this order's part), CAD. */
  chargesCadMinor: number
  /** This order's part of the dead miles before the trip (fuel + driver pay), CAD. */
  deadMilesCadMinor: number
  /** The driver pay in it; null when the driver has no rate. */
  deadMilesPayCadMinor: number | null
  /** card: from the trip sheet; estimate: planned; none: no dead miles. */
  deadMilesSource: FuelSource
  /** Everything above, dead miles included. */
  costCadMinor: number
  marginCadMinor: number | null
  /** The driver is an owner-operator (fuel counted for now; who pays it is still to be confirmed). */
  ownerOperator: boolean
  /** Other orders this trip also carries. */
  otherOrders: { id: string; number: string | null }[]
  charges: DispatchCharge[]
  /** The places the trip drives through, from first and to last, with what happens at each; empty for a plain A → B trip. */
  stops: RouteStop[]
}

export type StopKind = 'pick' | 'drop'

/** A pick-up or drop between an order's pickup and delivery. */
export interface OrderStop {
  id: string
  kind: StopKind
  location: Location
  stopOn: string | null
}

/** A place a trip (dispatch) stops at, and what it does there for which order. */
export interface RouteStop {
  location: Location
  events: { kind: StopKind; orderId: string; orderNumber: string | null }[]
}

/** A trip that's already going, offered for an order (Use a trip from another order). */
export interface TripCandidate {
  dispatch: Pick<Dispatch, 'id' | 'number' | 'origin' | 'destination' | 'unit' | 'driver' | 'pickupOn' | 'deliveryOn' | 'plannedKm'>
  orders: { id: string; number: string | null }[]
  /** The trip's places now, and with this order on it. */
  stops: Location[]
  stopsAfter: RouteStop[]
  /** This order's places the trip doesn't reach. */
  leftOff: { kind: StopKind; location: Location }[]
  /** About how many km the trip would be with this order on it (planned km + the straight-line detour). */
  kmAfter: number | null
  locked: boolean
  why: string
  good: boolean
}

export type OrderStatus = 'needs_trip' | 'planned' | 'moving' | 'sheets_in' | 'final'

export interface OrderMoney {
  priceCadMinor: number | null
  extraMoneyCadMinor: number
  revenueCadMinor: number | null
  costCadMinor: number
  marginCadMinor: number | null
  /** Every trip's sheet is approved: the numbers are final, not "so far". */
  final: boolean
}

export interface Order {
  id: string
  /** The TMS order number; null on orders made from dispatches saved before orders existed (the office types it in). */
  number: string | null
  origin: Location
  destination: Location
  port: PortOfEntry | null
  pickupOn: string
  deliveryOn: string | null
  customers: OrderCustomer[]
  status: OrderStatus
  money: OrderMoney
  tripCount: number
  sheetsIn: number
  tripNumbers: string[]
  /** Pick-ups and drops between pickup and delivery, in order; empty for a plain A → B order. */
  stops: OrderStop[]
  /** A trip on this order also carries another order. */
  shared: boolean
  createdBy: string
  createdAt: string
  updatedBy: string
  updatedAt: string
}

export interface OrderCustomerSplit {
  customerLineId: string
  customer: { id: string; name: string }
  rate: Money
  revenueCadMinor: number | null
  costShareCadMinor: number
  marginCadMinor: number | null
}

export interface OrderGap {
  afterDispatchId: string
  from: Location
  to: Location
}

export interface OrderEdit {
  id: string
  orderId: string
  field: string
  oldValue: string | null
  newValue: string | null
  editedBy: string
  editedAt: string
}

export interface OrderDetail extends Order {
  trips: OrderTrip[]
  split: OrderCustomerSplit[]
  gaps: OrderGap[]
  edits: OrderEdit[]
  /** Cents per km used for fuel estimates before a trip sheet is in; null when there is no recent fuel price. */
  fuelEstimatePerKmMinor: number | null
}

export interface OrderCustomerInput {
  id?: string | null
  customerId: string
  rateType: RateType
  unitPriceMinor: number
  currency: Currency
}

export interface OrderInput {
  number: string
  originId: string
  destinationId: string
  portId: string | null
  pickupOn: string
  deliveryOn: string | null
  customers: OrderCustomerInput[]
  /** Stops between pickup and delivery, in order. */
  stops?: OrderStopInput[]
}

export interface OrderStopInput {
  id?: string | null
  kind: StopKind
  locationId: string
  stopOn: string | null
}

/** A trip added to or changed on an order. Money is minor units; driver pay is CAD. */
export interface OrderTripInput {
  originId: string
  destinationId: string
  portId?: string | null
  tripNumber?: string | null
  driverId: string | null
  unitId: string | null
  pickupOn: string
  deliveryOn: string | null
  driverPayType?: RateType | null
  driverPayMinor?: number | null
  saveDriverRate?: boolean
  /** Share of the order price in percent (0–100, up to two decimals); null = by planned miles. */
  sharePercent?: number | null
}

export interface DispatchChargeInput {
  kind: 'cost' | 'money'
  label: string
  amountMinor: number
  currency: Currency
}

/** Past rates on a lane, compared in CAD (each rate frozen at its pickup date's Bank of Canada rate). */
export interface LaneStats {
  trips: number
  last: Money | null
  lastRunOn: string | null
  avgCadMinor: number | null
  minCadMinor: number | null
  maxCadMinor: number | null
  /** CAD minor units per planned mile, from the average rate. */
  perMileCadMinor: number | null
  /** From trips with a linked envelope: revenue ÷ miles actually driven, and fuel per mile (CAD minor). */
  actualPerMileCadMinor: number | null
  fuelPerMileCadMinor: number | null
  /** Margin per mile driven after fuel, tolls and other trip costs (CAD minor). */
  marginPerMileCadMinor: number | null
}

export interface LaneSummary {
  key: string
  origin: Location
  destination: Location
  port: PortOfEntry | null
  plannedKm: number | null
  stats: LaneStats
  /** Rate history, oldest first, CAD minor. */
  history: { date: string; cadMinor: number }[]
  /** How the most recent trip on the lane was priced, for the price hint in the form. */
  lastPricing: { pricing: DispatchPricing; currency: Currency } | null
}

/** Result of the one internal distance(origin, destination, port?) call. */
export interface RoutePlan {
  key: string
  km: number
  minutes: number | null
  /** [lon, lat] pairs. */
  line: [number, number][]
  provider: string
  cached: boolean
  fetchedAt: string
  /** Through stops: each leg's km, in order. */
  legs?: { fromId: string; toId: string; km: number }[]
}

export interface UnitSuggestion {
  unit: UnitRef
  lastUsedOn: string
}

export interface DispatchSearchHit {
  type: 'customer' | 'driver' | 'unit' | 'location' | 'port' | 'dispatch' | 'order'
  id: string
  label: string
  sub: string
  /** Where Enter goes: a dispatch record, or the dispatch home with a filter. */
  to: string
  params?: Record<string, string>
  search?: Record<string, string>
}
