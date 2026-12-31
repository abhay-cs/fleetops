import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { FuelPriceBoard, FuelPriceFileResult, FuelPriceHistory, FuelPriceUploadRow } from '@shared/fuelPrices'
import type {
  AttentionItem,
  BooksHealth,
  DocType,
  DocumentDetail,
  DocumentSummary,
  Driver,
  Mechanic,
  FleetAnalytics,
  FleetMilesSplit,
  FleetMonthly,
  FleetTelematics,
  FuelCardRow,
  FuelCheck,
  FuelPurchase,
  FuelSyncStatus,
  FuelUploadResult,
  TripNumberSettings,
  FuelTargetSetting,
  Trip,
  TripEdit,
  UnitMonthlyReport,
  UnitMonthlySeries,
  SamsaraMatch,
  SamsaraStatus,
  UnitLive,
  UnitRoute,
  UnitTelemetry,
  FxLatest,
  GridEdit,
  Me,
  MetricValue,
  PurchaseOrder,
  ReviewStatus,
  ScanUsage,
  SearchHit,
  Unit,
  UnitProfile,
  Vendor,
  VendorCluster,
  WorkOrder,
  Customer,
  Currency,
  Dispatch,
  DispatchDetail,
  DispatchInput,
  DispatchSearchHit,
  LaneSummary,
  Location,
  PortOfEntry,
  RateType,
  AddressSuggestion,
  ResolvedAddress,
  TownOption,
  RoutePlan,
  UnitSuggestion,
  LoadSuggestion,
  PoFromWorkOrderGroup,
  PoLine,
  PoSuggestion,
  DataFlag,
  DeadMiles,
  DeadMilesInput,
  DispatchChargeInput,
  Order,
  OrderDetail,
  OrderInput,
  OrderTripInput,
  TripCandidate,
} from '@shared/types'
import type { NewUnitInput } from '@shared/unitEdit'
import { api, shouldRetry } from './api'
import { isComingSoon } from './comingSoon'
import { scopeParams, useGlobalFilters } from './filters'

/** Keep the previous result while a new date range loads, but never show another unit's data in its place. */
const sameUnitOnly =
  (id: string) =>
  <T,>(prev: T | undefined, prevQuery: { queryKey: QueryKey } | undefined): T | undefined =>
    prevQuery?.queryKey[1] === id ? prev : undefined

export function useScope() {
  const f = useGlobalFilters()
  return scopeParams(f)
}

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me'), staleTime: Infinity, retry: false })
export const useHealth = () => useQuery({ queryKey: ['health'], queryFn: () => api<{ ok: boolean; db: string }>('/api/health'), retry: false })

export function useWorkOrders() {
  const scope = useScope()
  return useQuery({ queryKey: ['work-orders', scope], placeholderData: keepPreviousData, queryFn: () => api<WorkOrder[]>('/api/work-orders', { params: scope }) })
}

export function usePurchaseOrders(ledger: 'main' | 'extras') {
  const scope = useScope()
  return useQuery({
    queryKey: ['purchase-orders', ledger, scope], placeholderData: keepPreviousData,
    queryFn: () => api<PurchaseOrder[]>('/api/purchase-orders', { params: { ...scope, ledger } }),
  })
}

export function useUnits() {
  const scope = useScope()
  return useQuery({ queryKey: ['units', scope], placeholderData: keepPreviousData, queryFn: () => api<Unit[]>('/api/units', { params: scope }) })
}

/** Unit list for pickers: independent of the date range. */
export const useUnitOptions = () =>
  useQuery({ queryKey: ['unit-options'], queryFn: () => api<Unit[]>('/api/units'), staleTime: 5 * 60_000 })

export function useUnitProfile(id: string) {
  const { from, to } = useScope()
  return useQuery({ queryKey: ['unit', id, from, to], placeholderData: sameUnitOnly(id), queryFn: () => api<UnitProfile>(`/api/units/${id}`, { params: { from, to } }) })
}

/** Trips in the global scope, or one unit's (a truck's envelopes, or the ones a trailer was pulled on). */
export function useTrips(unitId?: string) {
  const g = useScope()
  const scope = unitId ? { ...g, unit: unitId, kind: undefined } : g
  return useQuery({ queryKey: ['trips', scope], placeholderData: keepPreviousData, queryFn: () => api<Trip[]>('/api/trips', { params: scope }) })
}

/** The fleet's monthly report for one unit; `month` null = last complete month (server decides). */
/** The unit page's month-by-month cards over the global date range (each month cut to the days inside it). */
export function useUnitMonthlySeries(id: string) {
  const { from, to } = useGlobalFilters()
  return useQuery({
    queryKey: ['unit-monthly', id, 'series', from, to],
    placeholderData: sameUnitOnly(id),
    queryFn: () => api<UnitMonthlySeries>(`/api/units/${id}/monthly-series`, { params: { from, to } }),
  })
}

export function useUnitMonthly(id: string, month: string | null) {
  return useQuery({
    queryKey: ['unit-monthly', id, month],
    placeholderData: sameUnitOnly(id),
    queryFn: () => api<UnitMonthlyReport>(`/api/units/${id}/monthly`, { params: { month } }),
  })
}

export function useFleetMonthly(month: string | null) {
  const { kind } = useScope()
  return useQuery({ queryKey: ['fleet-monthly', month, kind], placeholderData: keepPreviousData, queryFn: () => api<FleetMonthly>('/api/analytics/fleet-monthly', { params: { month, kind } }) })
}

/** Loaded vs dead miles per truck, for the page's date range (and truck, when one is picked). */
export function useMilesSplit() {
  const { from, to, unit } = useGlobalFilters()
  return useQuery({ queryKey: ['miles-split', from, to, unit ?? null], placeholderData: keepPreviousData, queryFn: () => api<FleetMilesSplit>('/api/analytics/miles-split', { params: { from, to, unit } }) })
}

export function useFuelPurchases(check: FuelCheck | 'issues' | 'all', unitId?: string) {
  const g = useScope()
  const scope = unitId ? { ...g, unit: unitId, kind: undefined } : g
  return useQuery({ queryKey: ['fuel-purchases', scope, check], placeholderData: keepPreviousData, queryFn: () => api<FuelPurchase[]>('/api/fuel/purchases', { params: { ...scope, check } }) })
}

export const useFuelStatus = () => useQuery({ queryKey: ['fuel-status'], queryFn: () => api<FuelSyncStatus>('/api/fuel/status'), staleTime: 60_000 })

export const useFuelCards = () => useQuery({ queryKey: ['fuel-cards'], queryFn: () => api<FuelCardRow[]>('/api/fuel/cards') })

export function useUploadFuel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (files: File[]) => {
      const body = new FormData()
      for (const file of files) body.append('files', file)
      // Card-report PDFs are large; the Worker reads every page. Give it two minutes before the client gives up.
      return api<{ files: FuelUploadResult[] }>('/api/fuel/uploads', { method: 'POST', body, timeoutMs: 120_000 })
    },
    onSuccess: () => Promise.all(['fuel-purchases', 'fuel-status', 'fuel-cards'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  })
}

/** Put a fuel card in a truck. `from` moves the card's purchases from that date on to the new truck. */
export function useSetFuelCard() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { card: string; unitId: string | null; from?: string | null }) =>
      api<FuelCardRow & { updated: number }>(`/api/fuel/cards/${encodeURIComponent(input.card)}`, { method: 'PUT', json: { unitId: input.unitId, from: input.from ?? null } }),
    onSuccess: () => Promise.all(['fuel-purchases', 'fuel-status', 'fuel-cards'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  })
}

const FUEL_CARD_KEYS = ['fuel-purchases', 'fuel-status', 'fuel-cards', 'attention']

/** Add a card before any file names it. */
export function useAddFuelCard() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { card: string; unitId: string | null; note?: string | null }) => api<FuelCardRow & { updated: number }>('/api/fuel/cards', { method: 'POST', json: input }),
    onSuccess: () => Promise.all(FUEL_CARD_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  })
}

/** Delete a card with no purchases (409 when it has some: cancel it instead). */
export function useDeleteFuelCard() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (card: string) => api<{ ok: true }>(`/api/fuel/cards/${encodeURIComponent(card)}`, { method: 'DELETE' }),
    onSuccess: () => Promise.all(FUEL_CARD_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  })
}

/** Cancel a lost or replaced card from a date, or reactivate it (`on` null). */
export function useCancelFuelCard() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { card: string; on: string | null }) =>
      api<FuelCardRow & { flagged: number }>(`/api/fuel/cards/${encodeURIComponent(input.card)}/cancel`, { method: 'POST', json: { on: input.on } }),
    onSuccess: () => Promise.all([...FUEL_CARD_KEYS, 'flags'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  })
}

export function useFuelPriceBoard(params: { network?: string; pinned?: string; product?: string }) {
  return useQuery({
    queryKey: ['fuel-prices', 'board', params],
    placeholderData: keepPreviousData,
    queryFn: () => api<FuelPriceBoard>('/api/fuel-prices', { params }),
  })
}

export const useFuelPriceUploads = () => useQuery({ queryKey: ['fuel-prices', 'uploads'], queryFn: () => api<FuelPriceUploadRow[]>('/api/fuel-prices/uploads') })

export function useFuelPriceHistory(siteId: string, product: string, enabled: boolean) {
  return useQuery({
    queryKey: ['fuel-prices', 'history', siteId, product],
    enabled,
    queryFn: () => api<FuelPriceHistory>(`/api/fuel-prices/sites/${siteId}/history`, { params: { product } }),
  })
}

export function useUploadFuelPrices() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (files: File[]) => {
      const body = new FormData()
      for (const file of files) body.append('files', file)
      return api<{ files: FuelPriceFileResult[] }>('/api/fuel-prices/uploads', { method: 'POST', body })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['fuel-prices'] }),
  })
}

export function usePinFuelStop() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; pinned: boolean }) => api<{ id: string; pinned: boolean }>(`/api/fuel-prices/sites/${input.id}/pin`, { method: 'POST', json: { pinned: input.pinned } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['fuel-prices'] }),
  })
}

export const useDrivers = () => useQuery({ queryKey: ['drivers'], queryFn: () => api<Driver[]>('/api/drivers') })
export const useMechanics = () => useQuery({ queryKey: ['mechanics'], queryFn: () => api<Mechanic[]>('/api/mechanics') })
export const useVendors = () => useQuery({ queryKey: ['vendors'], queryFn: () => api<Vendor[]>('/api/vendors') })
export const useVendorClusters = () => useQuery({ queryKey: ['vendor-clusters'], queryFn: () => api<VendorCluster[]>('/api/vendor-clusters'), enabled: !isComingSoon('vendorMerge') })

export function useDocuments(status: 'queue' | 'all' | string = 'queue') {
  return useQuery({
    queryKey: ['documents', status],
    queryFn: () => api<DocumentSummary[]>('/api/documents', { params: { status } }),
    // extraction runs in the background: keep the queue fresh while anything is in flight
    refetchInterval: (q) => (q.state.data?.some((d) => d.status === 'received' || d.status === 'extracting') ? 2000 : false),
  })
}

export const useDocument = (id: string) =>
  useQuery({
    queryKey: ['document', id],
    queryFn: () => api<DocumentDetail>(`/api/documents/${id}`),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.status === 'received' || q.state.data?.status === 'extracting' ? 1500 : false),
  })

export function useAttention() {
  const scope = useScope()
  return useQuery({ queryKey: ['attention', scope], placeholderData: keepPreviousData, queryFn: () => api<AttentionItem[]>('/api/attention', { params: scope }) })
}

export function useMetrics() {
  const scope = useScope()
  return useQuery({ queryKey: ['metrics', scope], placeholderData: keepPreviousData, queryFn: () => api<MetricValue[]>('/api/metrics', { params: scope }) })
}

export function useFleet() {
  const scope = useScope()
  return useQuery({ queryKey: ['fleet', scope], placeholderData: keepPreviousData, queryFn: () => api<FleetAnalytics>('/api/analytics/fleet', { params: scope }), enabled: !isComingSoon('fleetCharts') })
}

export const useBooksHealth = () => useQuery({ queryKey: ['books-health'], queryFn: () => api<BooksHealth>('/api/books-health') })
export const useUsage = () => useQuery({ queryKey: ['usage'], queryFn: () => api<ScanUsage>('/api/usage') })
export const useTripNumbers = () => useQuery({ queryKey: ['trip-numbers'], queryFn: () => api<TripNumberSettings>('/api/settings/trip-numbers') })

export function useSetTripNumbers() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (lastNumberUsed: number) => api<TripNumberSettings>('/api/settings/trip-numbers', { method: 'PUT', json: { lastNumberUsed } }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['trip-numbers'] }), qc.invalidateQueries({ queryKey: ['dispatches'] })]),
  })
}

const FUEL_TARGET_DEFAULT = 3
export const useFuelTarget = () => useQuery({ queryKey: ['fuel-target'], queryFn: () => api<FuelTargetSetting>('/api/settings/fuel-target'), staleTime: 5 * 60_000 })
/** The fleet km/L target to draw and colour against: the office's setting, 3 while it loads. */
export const useFuelTargetValue = () => useFuelTarget().data?.kmPerL ?? FUEL_TARGET_DEFAULT

export function useSetFuelTarget() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (kmPerL: number) => api<FuelTargetSetting>('/api/settings/fuel-target', { method: 'PUT', json: { kmPerL } }),
    onSuccess: (data) => {
      qc.setQueryData(['fuel-target'], data)
      return Promise.all([['fleet-telematics'], ['unit-telemetry']].map((queryKey) => qc.invalidateQueries({ queryKey })))
    },
  })
}

export const useFx = () => useQuery({ queryKey: ['fx'], queryFn: () => api<FxLatest>('/api/fx/latest'), staleTime: 10 * 60_000 })

export const useSearchHits = (q: string) =>
  useQuery({ queryKey: ['search', q], queryFn: () => api<SearchHit[]>('/api/search', { params: { q } }), enabled: q.trim().length > 0, placeholderData: (p) => p })

// ---------------------------------------------------------------- mutations

/** Everything that can change after an edit or approval. */
const DERIVED: QueryKey[] = [['attention'], ['metrics'], ['books-health'], ['documents'], ['document'], ['units'], ['unit'], ['fleet'], ['unit-monthly'], ['fleet-monthly'], ['miles-split']]

function useInvalidate() {
  const qc = useQueryClient()
  return (extra: QueryKey[] = []) => Promise.all([...DERIVED, ...extra].map((queryKey) => qc.invalidateQueries({ queryKey })))
}

type RecordTable = 'work-orders' | 'purchase-orders' | 'trips'

/** Optimistic single-field edit; every edit is logged server-side as a field correction. */
export function useEditRecord<T extends { id: string }>(table: RecordTable, apply: (row: T, edit: GridEdit) => T) {
  const qc = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, edit }: { id: string; edit: GridEdit }) => api<T>(`/api/${table}/${id}`, { method: 'PATCH', json: edit }),
    onMutate: async ({ id, edit }) => {
      await qc.cancelQueries({ queryKey: [table] })
      const snapshots = qc.getQueriesData<T[]>({ queryKey: [table] })
      for (const [key, rows] of snapshots) if (rows) qc.setQueryData<T[]>(key, rows.map((r) => (r.id === id ? apply(r, edit) : r)))
      return { snapshots }
    },
    onError: (_err, _vars, ctx) => ctx?.snapshots.forEach(([key, rows]) => qc.setQueryData(key, rows)),
    onSuccess: (saved) => {
      for (const [key, rows] of qc.getQueriesData<T[]>({ queryKey: [table] }))
        if (rows) qc.setQueryData<T[]>(key, rows.map((r) => (r.id === saved.id ? saved : r)))
    },
    onSettled: () => invalidate([[table]]),
  })
}

export function useSetReviewStatus(table: RecordTable) {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (body: { ids: string[]; status: ReviewStatus }) =>
      api<{ changed: number }>(`/api/${table}/review-status`, { method: 'POST', json: body }),
    onSettled: () => invalidate([[table]]),
  })
}

/** Trip header field or a whole list of lines. The server recomputes litres, miles, earnings and pay, and
 * re-checks against Samsara, so the reply replaces the cached trip (grid row and review document). */
export function useEditTrip() {
  const qc = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, edit }: { id: string; edit: TripEdit }) => api<Trip>(`/api/trips/${id}`, { method: 'PATCH', json: edit }),
    onSuccess: (saved) => {
      for (const [key, rows] of qc.getQueriesData<Trip[]>({ queryKey: ['trips'] }))
        if (rows) qc.setQueryData<Trip[]>(key, rows.map((r) => (r.id === saved.id ? saved : r)))
      for (const [key, doc] of qc.getQueriesData<DocumentDetail>({ queryKey: ['document'] }))
        if (doc?.trip?.id === saved.id) qc.setQueryData<DocumentDetail>(key, { ...doc, trip: saved })
    },
    // Linking loads changes the dispatch side too (actuals, lanes) and the reports.
    onSettled: () => invalidate([['trips'], ['load-suggestions'], ['dispatches'], ['dispatch'], ['customer-lanes'], ['lane'], ['unit-monthly']]),
  })
}

/** Fill blank start/end odometer from Samsara day readings. Refreshes the document so "From Samsara" flags appear. */
export function useFillTripOdometer() {
  const qc = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => api<Trip>(`/api/trips/${id}/fill-odometer`, { method: 'POST' }),
    onSuccess: (saved) => {
      for (const [key, rows] of qc.getQueriesData<Trip[]>({ queryKey: ['trips'] }))
        if (rows) qc.setQueryData<Trip[]>(key, rows.map((r) => (r.id === saved.id ? saved : r)))
      for (const [key, doc] of qc.getQueriesData<DocumentDetail>({ queryKey: ['document'] }))
        if (doc?.trip?.id === saved.id) qc.setQueryData<DocumentDetail>(key, { ...doc, trip: saved })
    },
    onSettled: () => invalidate([['trips'], ['document'], ['documents'], ['flags']]),
  })
}

/** Dispatches that may belong on an envelope, best first (same trip number, then truck + dates). */
export function useLoadSuggestions(tripId: string | null) {
  return useQuery({ queryKey: ['load-suggestions', tripId], enabled: !!tripId, queryFn: () => api<LoadSuggestion[]>(`/api/trips/${tripId}/load-suggestions`) })
}

/** Settings-style single value edits (driver pay rate, tank size): plain PATCH, then refresh the list. */
export function useEditSetting(table: 'drivers' | 'units') {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, edit }: { id: string; edit: GridEdit }) => api<unknown>(`/api/${table}/${id}`, { method: 'PATCH', json: edit }),
    onSettled: () => invalidate([[table], ['trips'], ['unit-options']]),
  })
}

/** Retire (sold / out of service) or reactivate a unit. */
export function useSetUnitStatus() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; status: 'active' | 'inactive' | 'sold'; date?: string; note?: string }) => api<{ ok: true }>(`/api/units/${id}/status`, { method: 'POST', json: body }),
    onSettled: () => invalidate([['unit-options'], ['fleet-live']]),
  })
}

/** Add a unit by hand. */
export function useCreateUnit() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (body: NewUnitInput) => api<Unit>('/api/units', { method: 'POST', json: body }),
    onSettled: () => invalidate([['units'], ['unit-options']]),
  })
}

/** Delete a unit added by mistake (refused once anything points at it). */
export function useDeleteUnit() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => api<{ ok: true }>(`/api/units/${id}`, { method: 'DELETE' }),
    onSettled: () => invalidate([['units'], ['unit-options'], ['fleet-live']]),
  })
}

/** One PO per supplier from a work order's parts. */
export function useCreatePosFromWo() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ woId, groups }: { woId: string; groups: PoFromWorkOrderGroup[] }) =>
      api<PurchaseOrder[]>(`/api/work-orders/${woId}/purchase-orders`, { method: 'POST', json: { groups } }),
    onSettled: () => invalidate([['work-orders'], ['purchase-orders'], ['wo-purchase-orders']]),
  })
}

/** The POs linked to one work order (its cost is their CAD total). */
export const useWorkOrderPurchaseOrders = (woId: string | null) =>
  useQuery({ queryKey: ['wo-purchase-orders', woId], enabled: !!woId, queryFn: () => api<PurchaseOrder[]>('/api/purchase-orders', { params: { workOrder: woId! } }) })

/** Open flags on one record (used where there's no source photo to hang them on). */
export const useRecordFlags = (table: 'work_orders' | 'purchase_orders', id: string | null) =>
  useQuery({ queryKey: ['record-flags', table, id], enabled: !!id, queryFn: () => api<DataFlag[]>('/api/flags', { params: { table, record: id! } }) })

/** Existing POs that may belong to a work order (same unit, near date, same shop or part number). */
export const usePoSuggestions = (woId: string | null) =>
  useQuery({ queryKey: ['wo-po-suggestions', woId], enabled: !!woId, queryFn: () => api<PoSuggestion[]>(`/api/work-orders/${woId}/po-suggestions`) })

/** Link a PO to a work order, or unlink it (workOrderId null). */
export function useLinkPo() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ poId, workOrderId }: { poId: string; workOrderId: string | null }) =>
      api<PurchaseOrder>(`/api/purchase-orders/${poId}/work-order`, { method: 'POST', json: { workOrderId } }),
    onSettled: () => invalidate([['purchase-orders'], ['wo-purchase-orders'], ['wo-po-suggestions'], ['work-orders']]),
  })
}

/** Reject a work order (duplicate, junk row) with a reason, or restore it. */
export function useRejectWorkOrder() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string | null }) =>
      reason == null ? api<{ ok: true }>(`/api/work-orders/${id}/restore`, { method: 'POST' }) : api<{ ok: true }>(`/api/work-orders/${id}/reject`, { method: 'POST', json: { reason } }),
    onSettled: () => invalidate([['work-orders'], ['books-health']]),
  })
}

/** Replace a PO's part lines (part number, qty, price per unit). */
export function useEditPoLines() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, lines }: { id: string; lines: Omit<PoLine, 'id'>[] }) => api<PurchaseOrder>(`/api/purchase-orders/${id}/lines`, { method: 'PUT', json: { lines } }),
    onSettled: () => invalidate([['purchase-orders'], ['wo-purchase-orders']]),
  })
}

export function useUpload() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ docType, file, back, manual, template }: { docType: DocType; file: File | null; back?: File | null; manual?: boolean; template?: string }) => {
      const form = new FormData()
      form.set('docType', docType)
      if (manual) form.set('channel', 'manual')
      if (template) form.set('template', template)
      if (file) form.set('file', file)
      if (back) form.set('back', back)
      // Photos over a slow connection need longer than the default request timeout.
      return api<DocumentSummary>('/api/documents', { method: 'POST', body: form, timeoutMs: 120_000 })
    },
    onSettled: () => invalidate(),
  })
}

export function useRejectDocument() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/documents/${id}/reject`, { method: 'POST', json: { reason } }),
    onSettled: () => invalidate(),
  })
}

export function useDismissFlag() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => api(`/api/flags/${id}/dismiss`, { method: 'POST' }),
    onSettled: () => invalidate([['work-orders'], ['purchase-orders'], ['trips'], ['record-flags']]),
  })
}

export function useResolveCluster() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; action: 'accept' | 'split'; name?: string; members?: string[] }) =>
      api<VendorCluster>(`/api/vendor-clusters/${id}`, { method: 'POST', json: body }),
    onSettled: () => invalidate([['vendor-clusters'], ['vendors'], ['purchase-orders']]),
  })
}

// ---------------------------------------------------------------- Samsara / telematics

export const useFleetLive = () =>
  // No timer: the live-updates loop (src/lib/live.ts) refreshes this when the Samsara snapshot writes a 'live' change.
  useQuery({ queryKey: ['fleet-live'], queryFn: () => api<UnitLive[]>('/api/fleet/live'), staleTime: 30_000 })

export function useFleetTelematics() {
  const scope = useScope()
  return useQuery({ queryKey: ['fleet-telematics', scope], placeholderData: keepPreviousData, queryFn: () => api<FleetTelematics>('/api/fleet/telematics', { params: scope }) })
}

export function useUnitTelemetry(id: string) {
  const { from, to } = useScope()
  return useQuery({ queryKey: ['unit-telemetry', id, from, to], placeholderData: sameUnitOnly(id), queryFn: () => api<UnitTelemetry>(`/api/units/${id}/telemetry`, { params: { from, to } }) })
}

// ---- route map window: shared by the Route tab and its hover prefetch, so both produce the same query key.
export const DEFAULT_ROUTE_DAYS = 1
/** "Now" rounded down to 5 min: stable between hover and click, and matches the Worker's 2-min edge cache well. */
export const routeNow = () => Math.floor(Date.now() / 300_000) * 300_000
export const routeDefaultEndDay = (now: number, rangeTo: string) => new Date(Math.min(now, Date.parse(`${rangeTo}T23:59:59`))).toISOString().slice(0, 10)
export function routeWindow(now: number, endDay: string, days: number) {
  const to = new Date(Math.min(now, Date.parse(`${endDay}T23:59:59`))).toISOString()
  return { from: new Date(Date.parse(to) - days * 86_400_000).toISOString(), to }
}
const routeQuery = (id: string, from: string, to: string) => ({
  queryKey: ['unit-route', id, from, to],
  queryFn: () => api<UnitRoute>(`/api/units/${id}/route`, { params: { from, to } }),
  staleTime: 5 * 60_000,
  retry: false,
})

/** Route window is chosen on the map (≤ 7 days), independent of the global month range. */
export const useUnitRoute = (id: string, from: string, to: string, enabled = true) => useQuery({ ...routeQuery(id, from, to), enabled })

/** Start the default route request early (Route tab hover/focus). De-duplicated with the tab's own query. */
export function prefetchUnitRoute(qc: ReturnType<typeof useQueryClient>, id: string, rangeTo: string) {
  const now = routeNow()
  const w = routeWindow(now, routeDefaultEndDay(now, rangeTo), DEFAULT_ROUTE_DAYS)
  return qc.prefetchQuery(routeQuery(id, w.from, w.to))
}

export const useSamsaraStatus = () => useQuery({ queryKey: ['samsara-status'], queryFn: () => api<SamsaraStatus>('/api/samsara/status') })
export const useSamsaraMatches = () => useQuery({ queryKey: ['samsara-matches'], queryFn: () => api<SamsaraMatch[]>('/api/samsara/matches') })

export function useDecideMatch() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ vehicleId, ...body }: { vehicleId: string; action: 'confirm' | 'skip' | 'create'; unitId?: string; unitNumber?: string; kind?: 'truck' | 'trailer' }) =>
      api(`/api/samsara/matches/${vehicleId}`, { method: 'POST', json: body }),
    onSettled: () => Promise.all([['samsara-matches'], ['samsara-status'], ['unit-options'], ['units']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

export function useSamsaraSync() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (job: string) => api<{ ok: boolean; rows: number }>('/api/samsara/sync', { method: 'POST', json: { job } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['samsara-status'] }),
  })
}

export function useSamsaraBackfill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (months: number) => api<{ ok: boolean; queued: number }>('/api/samsara/backfill', { method: 'POST', params: { months } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['samsara-status'] }),
  })
}

/** Re-run the Samsara verifier for one record. */
export function useReverify() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ table, id }: { table: 'work_orders' | 'purchase_orders'; id: string }) => api<{ findings: unknown[] }>(`/api/verify/${table}/${id}`, { method: 'POST' }),
    onSettled: () => invalidate([['work-orders']]),
  })
}

/** Create a unit for every unmatched Samsara vehicle (bootstrap before the Excel import). */
export function useBootstrapUnits() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ ok: boolean; created: number }>('/api/samsara/bootstrap-units', { method: 'POST' }),
    onSettled: () => Promise.all([['samsara-matches'], ['samsara-status'], ['unit-options'], ['units'], ['fleet-live']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

// ---------------------------------------------------------------- dispatch

export interface DispatchQuery {
  q?: string
  customer?: string
  lane?: string
  rmin?: number
  rmax?: number
  /** Override the global date range (the lane drawer shows every trip on the lane). */
  from?: string
  to?: string
}

export function useDispatches(filter: DispatchQuery, enabled = true) {
  const scope = useScope()
  return useQuery({
    queryKey: ['dispatches', scope, filter],
    placeholderData: keepPreviousData,
    enabled,
    queryFn: () => api<Dispatch[]>('/api/dispatches', { params: { ...scope, ...filter } as Record<string, string | number | undefined> }),
  })
}

export const useDispatch = (id: string | undefined) =>
  useQuery({ queryKey: ['dispatch', id], enabled: !!id, queryFn: () => api<DispatchDetail>(`/api/dispatches/${id}`) })

export const useCustomers = () => useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/api/customers') })

export function useCustomerLanes(customerId: string | undefined) {
  const scope = useScope()
  return useQuery({
    queryKey: ['customer-lanes', customerId, scope.from, scope.to],
    enabled: !!customerId,
    placeholderData: keepPreviousData,
    queryFn: () => api<LaneSummary[]>(`/api/customers/${customerId}/lanes`, { params: { from: scope.from, to: scope.to } }),
  })
}

export const useLocations = (customerId: string | undefined) =>
  useQuery({ queryKey: ['locations', customerId ?? null], placeholderData: keepPreviousData, queryFn: () => api<{ customer: Location[]; all: Location[] }>('/api/locations', { params: { customer: customerId } }) })

export const usePorts = () => useQuery({ queryKey: ['ports'], staleTime: Infinity, queryFn: () => api<PortOfEntry[]>('/api/ports') })

/** Address suggestions while typing (Google in live mode). `session` is one per search, for Google's billing. */
export const usePlaceSuggestions = (q: string, session: string, enabled = true) =>
  useQuery({
    queryKey: ['place-suggestions', q.trim().toLowerCase()],
    enabled: enabled && q.trim().length >= 3,
    staleTime: 5 * 60_000,
    retry: (n, err) => shouldRetry(n, err, 1),
    placeholderData: (p) => p,
    queryFn: () => api<AddressSuggestion[]>('/api/places/autocomplete', { method: 'POST', json: { q, session }, timeoutMs: 8_000 }),
  })

/** Google's full search, for when the suggestions don't have the place. */
export const fullPlaceSearch = (q: string) => api<AddressSuggestion[]>('/api/places/search', { method: 'POST', json: { q }, timeoutMs: 8_000 })

/** The street address of a picked business, to search with next (the person picks the address itself). */
export const businessAddress = (placeId: string, session: string) =>
  api<{ address: string }>('/api/places/business-address', { method: 'POST', json: { placeId, session }, timeoutMs: 8_000 }).then((r) => r.address)

/** The pin for a picked address (OpenStreetMap; see worker/geo/geocode.ts). */
export const useResolveAddress = () =>
  // Several free map lookups can run in turn (street, town, backup, nearest town), so allow more than one lookup's time.
  useMutation({ mutationFn: (body: { placeId: string | null; text: string; session?: string; kind?: 'address' | 'town' }) => api<ResolvedAddress>('/api/places/resolve', { method: 'POST', json: body, timeoutMs: 25_000 }) })

/** Towns to pin an address at when it can't be placed on the map (OpenStreetMap; see worker/geo/geocode.ts). */
export const useTownSearch = (q: string, region: string | null) =>
  useQuery({
    queryKey: ['town-search', q.trim().toLowerCase(), region],
    enabled: q.trim().length >= 2,
    staleTime: 5 * 60_000,
    retry: (n, err) => shouldRetry(n, err, 1),
    placeholderData: (p) => p,
    queryFn: () => api<TownOption[]>('/api/places/towns', { method: 'POST', json: { q, region }, timeoutMs: 10_000 }),
  })

/** The one distance(origin, destination, port?) call; cached server-side per lane. */
export const useRoutePlan = (origin: string | undefined, destination: string | undefined, port: string | null, via: readonly string[] = []) =>
  useQuery({
    queryKey: ['route', origin, destination, port, via.join(',')],
    enabled: !!origin && !!destination && (origin !== destination || via.length > 0),
    staleTime: Infinity,
    placeholderData: (p) => p,
    queryFn: () => api<RoutePlan>('/api/route', { params: { origin, destination, port: port ?? undefined, via: via.length ? via.join(',') : undefined } }),
  })

export const useLaneHistory = (origin: string | undefined, destination: string | undefined, port: string | null, customer: string | undefined) =>
  useQuery({
    queryKey: ['lane', origin, destination, port, customer ?? null],
    enabled: !!origin && !!destination,
    queryFn: () => api<{ lane: LaneSummary | null }>('/api/dispatches/lane', { params: { origin, destination, port: port ?? undefined, customer } }).then((r) => r.lane),
  })

export const useUnitSuggestion = (driverId: string | undefined) =>
  useQuery({
    queryKey: ['unit-suggestion', driverId],
    enabled: !!driverId,
    queryFn: () => api<{ suggestion: UnitSuggestion | null }>('/api/dispatches/suggest-unit', { params: { driver: driverId } }).then((r) => r.suggestion),
  })

export const useRecentWorkOrders = (unitId: string | undefined) =>
  useQuery({ queryKey: ['recent-work-orders', unitId], enabled: !!unitId, queryFn: () => api<WorkOrder[]>(`/api/units/${unitId}/recent-work-orders`) })

export const useDispatchSearch = (q: string) =>
  useQuery({ queryKey: ['dispatch-search', q], enabled: q.trim().length > 0, placeholderData: (p) => p, queryFn: () => api<DispatchSearchHit[]>('/api/dispatch/search', { params: { q } }) })

const DISPATCH_KEYS: QueryKey[] = [['dispatches'], ['dispatch'], ['customers'], ['customer-lanes'], ['locations'], ['lane'], ['unit-suggestion'], ['dispatch-search'], ['trip-numbers'], ['trips'], ['dead-miles'], ['miles-split']]

/** The dead miles a trip would get if it were saved like this. Null until the truck, start and pickup date are filled in. */
export const useDeadMilesPreview = (params: { unit: string; origin: string; destination?: string; pickup: string; delivery?: string; trip?: string; driver?: string; from?: string } | null) =>
  useQuery({ queryKey: ['dead-miles', params], enabled: !!params, queryFn: () => api<{ deadMiles: DeadMiles | null }>('/api/dead-miles/preview', { params: params! }) })

/** A person's correction of a saved trip's dead miles. */
export function useSetDeadMiles() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: DeadMilesInput }) => api<DispatchDetail>(`/api/dispatches/${id}/dead-miles`, { method: 'PUT', json: input }),
    onSettled: () => Promise.all(ORDER_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

export function useSaveDispatch() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: DispatchInput }) =>
      id ? api<DispatchDetail>(`/api/dispatches/${id}`, { method: 'PUT', json: input }) : api<Dispatch>('/api/dispatches', { method: 'POST', json: input }),
    onSettled: () => Promise.all(DISPATCH_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

// ---------------------------------------------------------------- orders

/** The order screens' switch (Settings → Orders). */
export const useOrdersSetting = () => useQuery({ queryKey: ['orders-setting'], staleTime: 60_000, queryFn: () => api<{ enabled: boolean }>('/api/settings/orders') })
export const useOrdersEnabled = () => useOrdersSetting().data?.enabled === true

export function useSetOrdersSetting() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) => api<{ enabled: boolean }>('/api/settings/orders', { method: 'PUT', json: { enabled } }),
    onSuccess: (data) => qc.setQueryData(['orders-setting'], data),
  })
}

export const useOrders = (filter: { q?: string; status?: 'open' | 'final' | 'all'; missing?: 'number' }) =>
  useQuery({ queryKey: ['orders', filter], placeholderData: keepPreviousData, queryFn: () => api<Order[]>('/api/orders', { params: filter as Record<string, string | undefined> }) })

export const useOrder = (id: string | undefined) => useQuery({ queryKey: ['order', id], enabled: !!id, queryFn: () => api<OrderDetail>(`/api/orders/${id}`) })

const ORDER_KEYS: QueryKey[] = [['orders'], ['order'], ...DISPATCH_KEYS]

/** Every change to an order answers with the whole order; it goes straight into the cache. */
function useOrderMutation<V>(fn: (v: V) => Promise<OrderDetail>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: (o) => qc.setQueryData(['order', o.id], o),
    onSettled: () => Promise.all(ORDER_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

export const useSaveOrder = () =>
  useOrderMutation(({ id, input }: { id?: string; input: OrderInput }) => (id ? api<OrderDetail>(`/api/orders/${id}`, { method: 'PATCH', json: input }) : api<OrderDetail>('/api/orders', { method: 'POST', json: input })))

export const useSaveOrderTrip = () =>
  useOrderMutation(({ orderId, dispatchId, input }: { orderId: string; dispatchId?: string; input: OrderTripInput & { afterDispatchId?: string | null } }) =>
    dispatchId ? api<OrderDetail>(`/api/orders/${orderId}/trips/${dispatchId}`, { method: 'PATCH', json: input }) : api<OrderDetail>(`/api/orders/${orderId}/trips`, { method: 'POST', json: input }),
  )

export const useRemoveOrderTrip = () => useOrderMutation(({ orderId, dispatchId }: { orderId: string; dispatchId: string }) => api<OrderDetail>(`/api/orders/${orderId}/trips/${dispatchId}`, { method: 'DELETE' }))

export const useTripCandidates = (orderId: string, enabled: boolean) =>
  useQuery({ queryKey: ['order', orderId, 'trip-candidates'], enabled, queryFn: () => api<TripCandidate[]>(`/api/orders/${orderId}/trip-candidates`) })

export const useLinkOrderTrip = () => useOrderMutation(({ orderId, tripNumber }: { orderId: string; tripNumber: string }) => api<OrderDetail>(`/api/orders/${orderId}/trips/link`, { method: 'POST', json: { tripNumber } }))

export const useAddCharge = () =>
  useOrderMutation(({ orderId, dispatchId, input }: { orderId: string; dispatchId: string; input: DispatchChargeInput }) => api<OrderDetail>(`/api/orders/${orderId}/trips/${dispatchId}/charges`, { method: 'POST', json: input }))

export const useEditCharge = () =>
  useOrderMutation(({ orderId, chargeId, input }: { orderId: string; chargeId: string; input: DispatchChargeInput }) => api<OrderDetail>(`/api/orders/${orderId}/charges/${chargeId}`, { method: 'PATCH', json: input }))

export const useRemoveCharge = () => useOrderMutation(({ orderId, chargeId }: { orderId: string; chargeId: string }) => api<OrderDetail>(`/api/orders/${orderId}/charges/${chargeId}`, { method: 'DELETE' }))

export function useCreateCustomer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string; defaultCurrency: Currency; defaultRateType: RateType }) => api<Customer>('/api/customers', { method: 'POST', json: body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['customers'] }),
  })
}

export function useCreateMechanic() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string }) => api<Mechanic>('/api/mechanics', { method: 'POST', json: body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['mechanics'] }),
  })
}

export function useEditMechanic() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, edit }: { id: string; edit: GridEdit }) => api<Mechanic>(`/api/mechanics/${id}`, { method: 'PATCH', json: edit }),
    onSettled: () => invalidate([['mechanics']]),
  })
}

export function useCreateDriver() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string; phone: string | null }) => api<Driver>('/api/drivers', { method: 'POST', json: body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['drivers'] }),
  })
}

/** Remove a driver added by mistake; a driver with dispatches or trip sheets answers 409 (make them inactive instead). */
export function useDeleteDriver() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ ok: true }>(`/api/drivers/${id}`, { method: 'DELETE' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['drivers'] }),
  })
}

export function useCreateLocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: Omit<Location, 'id'>) => api<Location>('/api/locations', { method: 'POST', json: body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['locations'] }),
  })
}
