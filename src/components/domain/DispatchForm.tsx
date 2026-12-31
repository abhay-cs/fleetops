// Add / edit a dispatch. Form on the left in typing order (customer → places → port → rate → driver → unit → driver pay → dates);
// live context on the right (route, distance, past rates on the lane, recent work orders on the unit).
// Layout follows the review screen: fieldsets with small uppercase legends, a sticky muted footer, ⌘/Ctrl+Enter saves.
import { Building2, CornerDownLeft, Loader2, Sparkles } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { crossesBorder, driverPayProblem, parseAmountInput, parseTripNumber, placeName, priceTotal, pricingProblem, RATE_TYPE_LABEL, tripNumberProblem, unitPriceText } from '@shared/dispatch'
import { formatInt, formatMinor, isoDate, parseIsoDate } from '@shared/format'
import { perMile, plannedMiles } from '@shared/tripLink'
import { RATE_TYPES, type Currency, type Customer, type Dispatch, type DispatchInput, type Location, type RateType } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Checkbox } from '@/registry/components/checkbox/checkbox'
import { DatePicker } from '@/registry/components/date-picker/date-picker'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Select } from '@/registry/components/select/select'
import { EntityPicker, type EntityGroup } from '~/components/ops/EntityPicker'
import { Kbd } from '~/components/ops/Page'
import {
  useCreateCustomer,
  useCreateLocation,
  useCustomers,
  useDrivers,
  useResolveAddress,
  useLaneHistory,
  useLocations,
  usePorts,
  useRecentWorkOrders,
  useRoutePlan,
  useSaveDispatch,
  useSetDeadMiles,
  useUnitOptions,
  useTripNumbers,
  useUnitSuggestion,
} from '~/lib/queries'
import { cn } from '~/lib/utils'
import { DeadMilesField, deadChoiceOf, deadCorrection, type DeadChoice } from './DeadMilesField'
import { DistancePanel, LaneRatesPanel, PlanMap, toPlannedRoute, WorkOrderWarning } from './DispatchContext'
import { NewDriverDialog } from './NewDriverDialog'
import { inputCls } from './ReviewField'
import { TownFallback, unplacedFrom, useAddressSearch, type Unplaced } from './PlacePicker'

export interface DispatchDraft {
  customerId: string | null
  originId: string | null
  destinationId: string | null
  portId: string | null
  /** How the load is priced. */
  rateType: RateType
  /** Price as typed ("2.85" per mile, "1,250.00" flat); parsed to minor units on save. */
  rate: string
  currency: Currency
  driverId: string | null
  /** Driver pay (CAD), per mile or flat, as typed. Blank = not set yet; dispatch often adds it after saving. */
  driverPayType: RateType
  driverPay: string
  /** True once someone typed or chose the pay; the driver's rate from the driver list no longer fills it. */
  driverPayTouched: boolean
  /** "Make this the driver's rate on the driver list" (per mile only). */
  saveDriverRate: boolean
  unitId: string | null
  /** True once someone picked the unit by hand; the driver's suggestion no longer overwrites it. */
  unitTouched: boolean
  pickupOn: string
  deliveryOn: string | null
  /** Trip number as typed. Blank: a new dispatch gets the next number, an edit keeps its own. */
  tripNumber: string
  /** Dead miles as chosen by a person; null = automatic. */
  dead: DeadChoice | null
}

/** 185000 → "1,850.00", the way the amount field shows a parsed value. */
export const amountText = (minor: number) => (minor / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function emptyDraft(over: Partial<DispatchDraft> = {}): DispatchDraft {
  return { customerId: null, originId: null, destinationId: null, portId: null, rateType: 'flat', rate: '', currency: 'CAD', driverId: null, driverPayType: 'per_mile', driverPay: '', driverPayTouched: false, saveDriverRate: false, unitId: null, unitTouched: false, pickupOn: isoDate(new Date()), deliveryOn: null, tripNumber: '', dead: null, ...over }
}

export function draftFromDispatch(d: Dispatch): DispatchDraft {
  return {
    customerId: d.customer.id,
    originId: d.origin.id,
    destinationId: d.destination.id,
    portId: d.port?.id ?? null,
    rateType: d.pricing.type,
    rate: amountText(d.pricing.unitPriceMinor),
    currency: d.rate.currencyOriginal ?? 'CAD',
    driverId: d.driver?.id ?? null,
    driverPayType: d.driverPay?.type ?? 'per_mile',
    driverPay: d.driverPay ? amountText(d.driverPay.unitPriceMinor) : '',
    driverPayTouched: !!d.driverPay,
    saveDriverRate: false,
    unitId: d.unit?.id ?? null,
    unitTouched: true,
    pickupOn: d.pickupOn,
    deliveryOn: d.deliveryOn,
    tripNumber: d.number,
    dead: deadChoiceOf(d),
  }
}

// ---------------------------------------------------------------- draft kept across palette / reloads (per tab)

const draftStorageKey = (key: string) => `fleet-dispatch-draft:${key}`
function readStoredDraft(key: string): DispatchDraft | null {
  try {
    const raw = sessionStorage.getItem(draftStorageKey(key))
    return raw ? (JSON.parse(raw) as DispatchDraft) : null
  } catch {
    return null
  }
}
function storeDraft(key: string, d: DispatchDraft | null) {
  try {
    if (d) sessionStorage.setItem(draftStorageKey(key), JSON.stringify(d))
    else sessionStorage.removeItem(draftStorageKey(key))
  } catch {
    /* convenience only */
  }
}

// ---------------------------------------------------------------- layout bits

export function Legend({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <legend className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">{children}</legend>
      {aside && <span className="ml-auto text-[11.5px] text-fg-3">{aside}</span>}
    </div>
  )
}

/** Same label treatment as Arc's Select and DatePicker, so custom and Arc fields line up in one form. */
export function Field({ label, htmlFor, error, note, wide, children }: { label: string; htmlFor?: string; error?: string; note?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2', wide && 'sm:col-span-2')}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-fg">
        {label}
      </label>
      {children}
      {error ? <p className="text-[12px] text-error">{error}</p> : note ? <p className="min-w-0 text-[12px] break-words text-fg-3">{note}</p> : null}
    </div>
  )
}

const newSession = () => crypto.randomUUID()

type PlaceField = 'originId' | 'destinationId'

/** A field whose address is still being placed on the map counts as filled. */
function withoutPending(e: Errors, pending: Partial<Record<PlaceField, unknown>>): Errors {
  const out = { ...e }
  if (pending.originId) delete out.origin
  if (pending.destinationId) delete out.destination
  return out
}

export const shortDate = (iso: string) => parseIsoDate(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })

type Errors = Partial<Record<'tripNumber' | 'customer' | 'origin' | 'destination' | 'port' | 'rate' | 'driverPay' | 'pickup' | 'delivery', string>>

function validate(d: DispatchDraft, crosses: boolean, plannedKm: number | null): Errors {
  const e: Errors = {}
  const numberIssue = tripNumberProblem(d.tripNumber)
  if (numberIssue) e.tripNumber = numberIssue
  if (!d.customerId) e.customer = 'Pick a customer.'
  if (!d.originId) e.origin = 'Pick where the load is picked up.'
  if (!d.destinationId) e.destination = 'Pick where it is delivered.'
  if (d.originId && d.originId === d.destinationId) e.destination = 'Same place as the origin.'
  if (crosses && !d.portId) e.port = 'This lane crosses the border: pick the crossing.'
  const price = parseAmountInput(d.rate)
  if (price == null) e.rate = d.rate.trim() ? 'Enter an amount like 2.85 or 1,850.00.' : 'Enter the price.'
  else {
    const problem = pricingProblem(d.rateType, price, plannedKm)
    if (problem) e.rate = problem
  }
  if (d.driverPay.trim()) {
    const pay = parseAmountInput(d.driverPay)
    const problem = pay == null ? 'Enter an amount like 0.65 or 400.00.' : driverPayProblem(d.driverPayType, pay, !!d.driverId, plannedKm)
    if (problem) e.driverPay = problem
  }
  if (!d.pickupOn) e.pickup = 'Enter the pickup date.'
  if (d.deliveryOn && d.pickupOn && d.deliveryOn < d.pickupOn) e.delivery = 'Delivery is before pickup.'
  return e
}

// ---------------------------------------------------------------- the form

export function DispatchForm({
  dispatchId,
  initial,
  draftKey,
  locked = false,
  onSaved,
  onCancel,
}: {
  /** Set when editing. */
  dispatchId?: string
  initial: DispatchDraft
  /** sessionStorage key for the unsaved draft ("new", or the dispatch id). */
  draftKey: string
  /** On an approved trip sheet: its dead miles no longer change. */
  locked?: boolean
  onSaved: (d: Dispatch, opts: { again: boolean; draft: DispatchDraft }) => void
  onCancel: () => void
}) {
  const tripNumbers = useTripNumbers()
  const ids = { tripNumber: useId(), customer: useId(), origin: useId(), destination: useId(), rate: useId(), driver: useId(), unit: useId(), driverPay: useId() }
  // A draft kept from before a field was added lacks it: the initial values fill the gaps.
  // A draft saved before the trip number field existed has no tripNumber: fall back to the initial one.
  const [d, setD] = useState<DispatchDraft>(() => {
    const stored = readStoredDraft(draftKey)
    return { ...initial, ...(stored ?? {}), tripNumber: stored?.tripNumber ?? initial.tripNumber }
  })
  const [errors, setErrors] = useState<Errors>({})
  const [showErrors, setShowErrors] = useState(false)
  const [newCustomer, setNewCustomer] = useState<string | null>(null)
  const [newDriver, setNewDriver] = useState<string | null>(null)
  // Addresses picked from search: shown in the field at once while the map pin is looked up in the background.
  const [pending, setPending] = useState<Partial<Record<PlaceField, { label: string; token: number }>>>({})
  const pendingJobs = useRef(new Map<PlaceField, { token: number; promise: Promise<void> }>())
  const [waitingForPlaces, setWaitingForPlaces] = useState(false)
  const dirty = useRef(false)

  const customers = useCustomers()
  const locations = useLocations(d.customerId ?? undefined)
  const ports = usePorts()
  const drivers = useDrivers()
  const units = useUnitOptions()
  const save = useSaveDispatch()
  const setDead = useSetDeadMiles()
  const [deadPending, setDeadPending] = useState(false)

  const allPlaces = useMemo(() => [...(locations.data?.customer ?? []), ...(locations.data?.all ?? [])], [locations.data])
  const [knownPlaces, setKnownPlaces] = useState<Record<string, Location>>({})
  const placeOf = (id: string | null) => (id ? allPlaces.find((l) => l.id === id) ?? knownPlaces[id] ?? null : null)
  const origin = placeOf(d.originId)
  const destination = placeOf(d.destinationId)
  const crosses = crossesBorder(origin, destination)
  const port = crosses ? ports.data?.find((p) => p.id === d.portId) ?? null : null
  const customer = customers.data?.find((c) => c.id === d.customerId) ?? null
  const unit = units.data?.find((u) => u.id === d.unitId) ?? null
  const driver = drivers.data?.find((x) => x.id === d.driverId) ?? null

  const route = useRoutePlan(d.originId ?? undefined, d.destinationId ?? undefined, crosses ? d.portId : null)
  const lane = useLaneHistory(d.originId ?? undefined, d.destinationId ?? undefined, crosses ? d.portId : null, d.customerId ?? undefined)
  const suggestion = useUnitSuggestion(d.driverId ?? undefined)
  const recentWos = useRecentWorkOrders(d.unitId ?? undefined)
  const plannedKm = d.originId && d.destinationId ? route.data?.km ?? null : null

  const set = (patch: Partial<DispatchDraft>) => {
    dirty.current = true
    setD((prev) => ({ ...prev, ...patch }))
  }

  // Keep the unsaved draft for this tab (survives the palette, a reload, or a quick look elsewhere).
  useEffect(() => {
    if (dirty.current) storeDraft(draftKey, d)
  }, [d, draftKey])

  // Live re-validation once the person has tried to save.
  useEffect(() => {
    if (showErrors) setErrors(withoutPending(validate(d, crosses, plannedKm), pending))
  }, [d, crosses, showErrors, plannedKm, pending])

  // A prefilled customer's usual currency and pricing, once the customer list has loaded (only while no price is typed).
  const defaultCurrency = customer?.defaultCurrency
  const defaultRateType = customer?.defaultRateType
  useEffect(() => {
    if (!defaultCurrency || !defaultRateType || dispatchId) return
    setD((prev) => (prev.rate.trim() || (prev.currency === defaultCurrency && prev.rateType === defaultRateType) ? prev : { ...prev, currency: defaultCurrency, rateType: defaultRateType }))
  }, [defaultCurrency, defaultRateType, dispatchId])

  // Driver pay starts from the driver's rate on the driver list, until someone types or changes it.
  const listRate = driver?.payPerMileMinor ?? null
  useEffect(() => {
    if (d.driverPayTouched) return
    const text = listRate != null ? amountText(listRate) : ''
    if (d.driverPayType !== 'per_mile' || d.driverPay !== text) setD((prev) => (prev.driverPayTouched ? prev : { ...prev, driverPayType: 'per_mile', driverPay: text }))
  }, [listRate, d.driverId, d.driverPayTouched, d.driverPayType, d.driverPay])
  const payMinor = parseAmountInput(d.driverPay)
  // The tickbox shows when a per-mile pay differs from (or there is none on) the driver list.
  const offerSaveRate = !!driver && d.driverPayType === 'per_mile' && payMinor != null && payMinor !== listRate

  // The driver's last unit is a suggestion: fill it only while the unit hasn't been picked by hand.
  useEffect(() => {
    const s = suggestion.data
    if (s && !d.unitTouched && d.unitId !== s.unit.id) setD((prev) => ({ ...prev, unitId: s.unit.id }))
  }, [suggestion.data, d.unitTouched, d.unitId])

  const submitRef = useRef<(again: boolean) => void>(() => {})
  const submit = (again: boolean) => {
    // A just-picked address is still being placed on the map: wait for it (a second or two), then save.
    if (pendingJobs.current.size) {
      setWaitingForPlaces(true)
      void Promise.allSettled([...pendingJobs.current.values()].map((j) => j.promise)).then(() =>
        setTimeout(() => {
          setWaitingForPlaces(false)
          submitRef.current(again)
        }),
      )
      return
    }
    if (deadPending) return void toast.message('Putting the address on the map… try again in a second.')
    const e = validate(d, crosses, plannedKm)
    setErrors(e)
    setShowErrors(true)
    if (Object.keys(e).length) {
      toast.error('Some fields need attention', { description: Object.values(e)[0] })
      return
    }
    const input: DispatchInput = {
      customerId: d.customerId!,
      originId: d.originId!,
      destinationId: d.destinationId!,
      portId: crosses ? d.portId : null,
      rateType: d.rateType,
      unitPriceMinor: parseAmountInput(d.rate)!,
      currency: d.currency,
      driverId: d.driverId,
      driverPayType: payMinor != null ? d.driverPayType : null,
      driverPayMinor: payMinor,
      saveDriverRate: offerSaveRate && d.saveDriverRate,
      unitId: d.unitId,
      pickupOn: d.pickupOn,
      deliveryOn: d.deliveryOn,
      tripNumber: d.tripNumber.trim() || null,
    }
    save.mutate(
      { id: dispatchId, input },
      {
        onSuccess: async (saved) => {
          storeDraft(draftKey, null)
          dirty.current = false
          const correction = locked ? null : deadCorrection(d.dead, initial.dead, d.unitId)
          if (correction) {
            try {
              await setDead.mutateAsync({ id: saved.id, input: correction })
            } catch (err) {
              toast.error('The trip is saved, but its dead miles were not changed', { description: err instanceof Error ? err.message : undefined })
            }
          }
          onSaved(saved, { again, draft: d })
        },
        onError: (err) => toast.error('Could not save the dispatch', { description: err.message }),
      },
    )
  }

  submitRef.current = submit

  const onFormKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault()
      submit(e.shiftKey && !dispatchId)
    } else if (e.target instanceof HTMLInputElement) {
      // Plain Enter in a field never saves: only ⌘/Ctrl+Enter or the Save button do.
      e.preventDefault()
    }
  }

  // ---- option lists
  const customerGroups: EntityGroup[] = [
    { heading: 'Customers', options: (customers.data ?? []).map((c) => ({ value: c.id, label: c.name, sub: `${c.tripCount} dispatches${c.lastRunOn ? ` · last ${c.lastRunOn}` : ''} · ${c.defaultCurrency}` })) },
  ]
  const placeOption = (l: Location) => ({ value: l.id, label: placeName(l), sub: l.address, keywords: [l.city, l.region, l.label ?? ''] })
  const placeGroups: EntityGroup[] = [
    { heading: customer ? `Used by ${customer.name}` : 'Places', options: (locations.data?.customer ?? []).map(placeOption) },
    { heading: 'All places', options: (locations.data?.all ?? []).map(placeOption) },
  ]
  const driverGroups: EntityGroup[] = [{ heading: 'Drivers', options: (drivers.data ?? []).filter((x) => x.status === 'active').map((x) => ({ value: x.id, label: x.name, keywords: x.aliases })) }]
  const trucks = (units.data ?? []).filter((u) => u.kind === 'truck' && u.status === 'active')
  const unitGroups: EntityGroup[] = [
    ...(suggestion.data ? [{ heading: 'Suggested', options: [{ value: suggestion.data.unit.id, label: suggestion.data.unit.unitNumber, sub: `Last used by this driver on ${shortDate(suggestion.data.lastUsedOn)}` }] }] : []),
    { heading: 'Trucks', options: trucks.filter((u) => u.id !== suggestion.data?.unit.id).map((u) => ({ value: u.id, label: u.unitNumber, sub: [u.make, u.modelYear].filter(Boolean).join(' · ') || undefined })) },
  ]

  const unitNote =
    suggestion.data && d.unitId === suggestion.data.unit.id && !d.unitTouched ? (
      <span className="inline-flex items-center gap-1">
        <Sparkles className="size-3 text-accent" aria-hidden /> Suggested · last used on {shortDate(suggestion.data.lastUsedOn)}. Change it if the driver is in another truck.
      </span>
    ) : d.driverId && suggestion.isSuccess && !suggestion.data ? (
      'No earlier dispatch for this driver, so no suggestion.'
    ) : undefined

  const planned = toPlannedRoute(route.data, origin, destination, port)

  // ---- address search in Origin / Destination: picking a suggestion saves it as a place and fills the field
  const resolve = useResolveAddress()
  const createLocation = useCreateLocation()
  const [addressSession, setAddressSession] = useState(newSession)
  const pickToken = useRef(0)
  /** Addresses Google found but the map couldn't place: the field shows "pick the nearest town". */
  const [unplaced, setUnplaced] = useState<Partial<Record<PlaceField, Unplaced>>>({})
  /** The field fills at once; the pin lookup and the save run in the background (Photon takes a second or two). */
  const pickAddress = (field: PlaceField, { placeId, text, label, kind }: { placeId: string; text: string; label: string; kind: 'address' | 'town' }) => {
    const session = addressSession // the search this pick ends
    const token = ++pickToken.current
    setPending((p) => ({ ...p, [field]: { label, token } }))
    setUnplaced((u) => ({ ...u, [field]: undefined }))
    set({ [field]: null } as Partial<DispatchDraft>)
    setAddressSession(newSession())
    const job = (async () => {
      try {
        const resolved = await resolve.mutateAsync({ placeId, text, session, kind })
        // Picked something else meanwhile (a saved place, or another address): don't save the abandoned one.
        if (pendingRef.current[field]?.token !== token) return
        const loc = await createLocation.mutateAsync({ ...resolved, placeId: resolved.placeId, label: null })
        if (pendingRef.current[field]?.token !== token) return
        setKnownPlaces((k) => ({ ...k, [loc.id]: loc }))
        set({ [field]: loc.id } as Partial<DispatchDraft>)
      } catch (err) {
        if (pendingRef.current[field]?.token !== token) return
        const u = unplacedFrom(err, placeId)
        if (u) setUnplaced((x) => ({ ...x, [field]: u }))
        else toast.error('Couldn’t place that address on the map', { description: err instanceof Error ? err.message : 'Pick it again, or try a nearby street.' })
      } finally {
        setPending((p) => (p[field]?.token === token ? { ...p, [field]: undefined } : p))
        if (pendingJobs.current.get(field)?.token === token) pendingJobs.current.delete(field)
      }
    })()
    pendingJobs.current.set(field, { token, promise: job })
  }
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const choosePlace = (field: PlaceField, id: string) => {
    // Picking a saved place cancels a background lookup still running for this field.
    setPending((p) => ({ ...p, [field]: undefined }))
    setUnplaced((u) => ({ ...u, [field]: undefined }))
    pendingJobs.current.delete(field)
    set({ [field]: id } as Partial<DispatchDraft>)
  }
  /** The town box for a field whose address couldn't be placed; picking a town saves the place and fills the field. */
  const townFallback = (field: PlaceField) => {
    const u = unplaced[field]
    if (!u) return null
    return (
      <TownFallback
        unplaced={u}
        onCancel={() => setUnplaced((x) => ({ ...x, [field]: undefined }))}
        onPlaced={(loc) => {
          setKnownPlaces((k) => ({ ...k, [loc.id]: loc }))
          choosePlace(field, loc.id)
        }}
      />
    )
  }
  const renewSession = () => setAddressSession(newSession())
  const originSearch = useAddressSearch(addressSession, renewSession, (a) => pickAddress('originId', a))
  const destinationSearch = useAddressSearch(addressSession, renewSession, (a) => pickAddress('destinationId', a))
  const placeNote = (field: PlaceField, place: Location | null): ReactNode => {
    if (pending[field])
      return (
        <span className="inline-flex items-center gap-1">
          <Loader2 className="size-3 animate-spin" aria-hidden /> Putting it on the map…
        </span>
      )
    if (!place) return undefined
    const pin = place.precision === 'city' ? ' · map pin at the city centre, distance is approximate' : place.precision === 'street' ? ' · map pin on the street' : ''
    return `${place.address}${pin}`
  }

  /** What happens with the number in the field: the next one, a jump ahead, or a changed number on an edit. */
  const tripNumberNote = (): ReactNode => {
    const typed = d.tripNumber.trim() ? parseTripNumber(d.tripNumber) : null
    const next = tripNumbers.data?.next ?? null
    if (dispatchId) return typed != null && String(typed) !== initial.tripNumber ? `Was ${initial.tripNumber}. A trip sheet linked by the old number is unlinked; the one with ${typed} links instead.` : 'The number the driver writes on the envelope.'
    if (typed == null) return next != null ? `Leave blank for the next number, ${next}.` : 'Leave blank for the next number.'
    if (next != null && typed > next + 50) return `Well past the next number (${next}): new dispatches will carry on from ${typed + 1}.`
    return 'The number the driver writes on the envelope.'
  }

  return (
    <div className="grid gap-4 xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_minmax(24rem,0.85fr)]">
      <form
        className="flex min-w-0 flex-col rounded-panel border border-line bg-surface xl:min-h-0 xl:overflow-hidden"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          submit(false)
        }}
        onKeyDown={onFormKey}
        noValidate
        aria-label={dispatchId ? 'Edit dispatch' : 'New dispatch'}
      >
        <div className="space-y-6 p-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto">
          <fieldset>
            <Legend>Customer</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Customer" htmlFor={ids.customer} error={errors.customer} wide>
                <EntityPicker
                  id={ids.customer}
                  value={d.customerId}
                  groups={customerGroups}
                  placeholder="Type a customer name…"
                  autoFocus={!d.customerId}
                  invalid={!!errors.customer}
                  onChange={(id) => {
                    const c = customers.data?.find((x) => x.id === id)
                    set({ customerId: id, ...(c && !d.rate.trim() ? { currency: c.defaultCurrency, rateType: c.defaultRateType } : {}) })
                  }}
                  create={{ label: (q) => (q ? `Add customer “${q}”` : 'Add a new customer'), onSelect: (q) => setNewCustomer(q) }}
                />
              </Field>
              <Field label="Trip number" htmlFor={ids.tripNumber} error={errors.tripNumber} note={tripNumberNote()}>
                <input
                  id={ids.tripNumber}
                  inputMode="numeric"
                  autoComplete="off"
                  className={cn(inputCls, 'num', errors.tripNumber ? 'border-error' : 'border-line')}
                  placeholder={!dispatchId && tripNumbers.data ? `${tripNumbers.data.next} (next)` : 'e.g. 7123'}
                  value={d.tripNumber}
                  onChange={(e) => set({ tripNumber: e.target.value })}
                />
              </Field>
            </div>
          </fieldset>

          <fieldset>
            <Legend aside={crosses ? 'Crosses the border' : undefined}>Route</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Origin" htmlFor={ids.origin} error={errors.origin} note={placeNote('originId', origin)}>
                <EntityPicker
                  id={ids.origin}
                  value={d.originId}
                  selectedLabel={pending.originId?.label ?? (origin ? placeName(origin) : undefined)}
                  groups={placeGroups}
                  placeholder="Type an address, town or business…"
                  invalid={!!errors.origin}
                  onChange={(id) => choosePlace('originId', id)}
                  remote={originSearch}
                />
                {townFallback('originId')}
              </Field>
              <Field label="Destination" htmlFor={ids.destination} error={errors.destination} note={placeNote('destinationId', destination)}>
                <EntityPicker
                  id={ids.destination}
                  value={d.destinationId}
                  selectedLabel={pending.destinationId?.label ?? (destination ? placeName(destination) : undefined)}
                  groups={placeGroups}
                  placeholder="Type an address, town or business…"
                  invalid={!!errors.destination}
                  onChange={(id) => choosePlace('destinationId', id)}
                  remote={destinationSearch}
                />
                {townFallback('destinationId')}
              </Field>
              {crosses && (
                <div className="grid gap-1 sm:col-span-2">
                  <Select
                    label="Port of entry"
                    placeholder="Pick the crossing…"
                    value={d.portId ?? ''}
                    onValueChange={(v) => set({ portId: v })}
                    options={(ports.data ?? []).map((p) => ({ value: p.id, label: p.name }))}
                    description={errors.port ? undefined : 'Changing the crossing re-routes and updates the planned km.'}
                  />
                  {errors.port && <p className="text-[12px] text-error">{errors.port}</p>}
                </div>
              )}
            </div>
          </fieldset>

          <fieldset>
            <Legend>Price</Legend>
            <div className="grid gap-3">
              <Field label="How is this load priced?">
                <SegmentedControl
                  label="How is this load priced?"
                  value={d.rateType}
                  onValueChange={(v) => set({ rateType: v as RateType })}
                  options={RATE_TYPES.map((t) => ({ value: t, label: RATE_TYPE_LABEL[t] }))}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                <Field label={d.rateType === 'flat' ? 'Price for the load' : 'Price per mile'} htmlFor={ids.rate} error={errors.rate}>
                  <div className="relative">
                    <input
                      id={ids.rate}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={d.rateType === 'flat' ? '0.00' : 'e.g. 2.85'}
                      className={cn(inputCls, 'num text-right', d.rateType === 'per_mile' && 'pr-16', errors.rate ? 'border-error' : 'border-line')}
                      value={d.rate}
                      onChange={(e) => set({ rate: e.target.value })}
                      onBlur={() => {
                        const m = parseAmountInput(d.rate)
                        if (m != null && amountText(m) !== d.rate) set({ rate: amountText(m) })
                      }}
                    />
                    {d.rateType === 'per_mile' && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[12px] text-fg-3">/ mile</span>}
                  </div>
                </Field>
                <Field label="Currency">
                  <SegmentedControl
                    label="Currency"
                    value={d.currency}
                    onValueChange={(v) => set({ currency: v as Currency })}
                    options={[
                      { value: 'CAD', label: 'CAD' },
                      { value: 'USD', label: 'USD' },
                    ]}
                  />
                </Field>
              </div>
              <PriceTotal draft={d} plannedKm={plannedKm} routing={route.isFetching} />
              {lane.data?.lastPricing && (
                <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-fg-2">
                  <span>
                    Last time on this route: <b className="font-medium text-fg">{unitPriceText(lane.data.lastPricing.pricing.type, lane.data.lastPricing.pricing.unitPriceMinor, lane.data.lastPricing.currency)}</b>
                    {lane.data.stats.lastRunOn && <> ({shortDate(lane.data.stats.lastRunOn)})</>}
                  </span>
                  <button
                    type="button"
                    className="text-accent hover:underline"
                    onClick={() => {
                      const lp = lane.data!.lastPricing!
                      set({ rateType: lp.pricing.type, rate: amountText(lp.pricing.unitPriceMinor), currency: lp.currency })
                    }}
                  >
                    Use the same price
                  </button>
                </p>
              )}
            </div>
          </fieldset>

          <fieldset>
            <Legend>Driver and unit</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Driver" htmlFor={ids.driver}>
                <EntityPicker
                  id={ids.driver}
                  value={d.driverId}
                  groups={driverGroups}
                  placeholder="Driver name…"
                  onChange={(id) => set({ driverId: id, unitTouched: d.unitId ? d.unitTouched : false })}
                  create={{ label: (q) => (q ? `Add driver “${q}”` : 'Add a new driver'), onSelect: (q) => setNewDriver(q) }}
                />
              </Field>
              <Field label="Unit" htmlFor={ids.unit} note={unitNote}>
                <EntityPicker id={ids.unit} value={d.unitId} selectedLabel={unit?.unitNumber} groups={unitGroups} placeholder="Truck number…" className="num" onChange={(id) => set({ unitId: id, unitTouched: true })} />
              </Field>
              {!locked && (
                <div className="empty:hidden sm:col-span-2">
                  <DeadMilesField
                    unitId={d.unitId}
                    originId={d.originId}
                    destinationId={d.destinationId}
                    pickupOn={d.pickupOn}
                    deliveryOn={d.deliveryOn}
                    driverId={d.driverId}
                    dispatchId={dispatchId}
                    customerId={d.customerId}
                    choice={d.dead}
                    onChange={(dead) => set({ dead })}
                    onPendingChange={setDeadPending}
                  />
                </div>
              )}
            </div>
          </fieldset>

          <fieldset>
            <Legend aside="Optional · can be added after saving">Driver pay</Legend>
            <div className="grid gap-3">
              <Field label="How is the driver paid?">
                <SegmentedControl
                  label="How is the driver paid?"
                  value={d.driverPayType}
                  onValueChange={(v) => set({ driverPayType: v as RateType, driverPayTouched: true })}
                  options={[
                    { value: 'per_mile', label: 'Per mile' },
                    { value: 'flat', label: 'Flat for the load' },
                  ]}
                />
              </Field>
              <Field
                label={d.driverPayType === 'flat' ? 'Pay for the load (CAD)' : 'Pay per mile (CAD)'}
                htmlFor={ids.driverPay}
                error={errors.driverPay}
                note={
                  !driver
                    ? 'Pick the driver first: their rate from the driver list fills in.'
                    : d.driverPayType === 'per_mile' && listRate != null && payMinor === listRate
                      ? `${driver.name}’s rate on the driver list.`
                      : listRate == null
                        ? `${driver.name} has no rate on the driver list yet.`
                        : `${driver.name}’s rate on the driver list is ${formatMinor(listRate)}/mi.`
                }
              >
                <div className="relative">
                  <input
                    id={ids.driverPay}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={d.driverPayType === 'flat' ? '0.00' : 'e.g. 0.65'}
                    className={cn(inputCls, 'num text-right', d.driverPayType === 'per_mile' && 'pr-16', errors.driverPay ? 'border-error' : 'border-line')}
                    value={d.driverPay}
                    onChange={(e) => set({ driverPay: e.target.value, driverPayTouched: true })}
                    onBlur={() => {
                      const m = parseAmountInput(d.driverPay)
                      if (m != null && amountText(m) !== d.driverPay) set({ driverPay: amountText(m) })
                    }}
                  />
                  {d.driverPayType === 'per_mile' && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[12px] text-fg-3">/ mile</span>}
                </div>
              </Field>
              <DriverPayTotal draft={d} plannedKm={plannedKm} routing={route.isFetching} />
              {offerSaveRate && driver && (
                <Checkbox
                  checked={d.saveDriverRate}
                  onCheckedChange={(c) => set({ saveDriverRate: c === true })}
                  label={`Make ${formatMinor(payMinor!)}/mi ${driver.name}’s rate on the driver list`}
                  description="New dispatches for this driver will start from it."
                />
              )}
            </div>
          </fieldset>

          <fieldset>
            <Legend>Planned dates</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1">
                <DatePicker label="Pickup" value={d.pickupOn ? parseIsoDate(d.pickupOn) : undefined} onChange={(v) => set({ pickupOn: v ? isoDate(v) : '' })} showToday />
                {errors.pickup && <p className="text-[12px] text-error">{errors.pickup}</p>}
              </div>
              <div className="grid gap-1">
                <DatePicker
                  label="Delivery"
                  placeholder="Not set"
                  value={d.deliveryOn ? parseIsoDate(d.deliveryOn) : undefined}
                  minDate={d.pickupOn ? parseIsoDate(d.pickupOn) : undefined}
                  onChange={(v) => set({ deliveryOn: v ? isoDate(v) : null })}
                />
                {errors.delivery && <p className="text-[12px] text-error">{errors.delivery}</p>}
              </div>
            </div>
          </fieldset>
        </div>

        {/* Sticky when the context column stacks below the form, so Save stays in reach. */}
        <footer className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-b-panel border-t border-line bg-muted px-4 py-2.5">
          <Button type="submit" size="sm" loading={save.isPending || setDead.isPending || waitingForPlaces}>
            {dispatchId ? 'Save changes' : 'Save'}
          </Button>
          {!dispatchId && (
            <Button type="button" size="sm" variant="secondary" disabled={save.isPending} onClick={() => submit(true)}>
              Save and add another
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              storeDraft(draftKey, null)
              onCancel()
            }}
          >
            Cancel
          </Button>
          <span className="ml-auto hidden items-center gap-1.5 text-[11.5px] text-fg-3 sm:inline-flex">
            <Kbd>⌘/Ctrl</Kbd>
            <Kbd>
              <CornerDownLeft className="inline size-2.5" />
            </Kbd>
            save{!dispatchId && (
              <>
                {' '}
                · add <Kbd>⇧</Kbd> for another
              </>
            )}
          </span>
        </footer>
      </form>

      <aside className="min-w-0 space-y-4 xl:min-h-0 xl:overflow-y-auto" aria-label="Lane context">
        <PlanMap planned={planned} loading={route.isFetching || !!pending.originId || !!pending.destinationId} className="h-64 xl:h-72" />
        <WorkOrderWarning unit={unit} workOrders={recentWos.data} />
        <DistancePanel plan={origin && destination ? route.data : null} loading={route.isFetching || !!pending.originId || !!pending.destinationId} />
        <LaneRatesPanel lane={origin && destination ? lane.data : null} km={route.data?.km} customerName={customer?.name} loading={lane.isFetching} />
      </aside>

      <NewDriverDialog initialName={newDriver} onClose={() => setNewDriver(null)} onCreated={(drv) => set({ driverId: drv.id, unitTouched: d.unitId ? d.unitTouched : false })} />
      <NewCustomerDialog
        initialName={newCustomer}
        onClose={() => setNewCustomer(null)}
        onCreated={(c) => set({ customerId: c.id, ...(d.rate.trim() ? {} : { currency: c.defaultCurrency, rateType: c.defaultRateType }) })}
      />
    </div>
  )
}

// ---------------------------------------------------------------- price total

/** The total, worked out in code from the price and (per mile) the planned distance, with the sum shown. */
function PriceTotal({ draft: d, plannedKm, routing }: { draft: DispatchDraft; plannedKm: number | null; routing: boolean }) {
  const price = parseAmountInput(d.rate)
  if (d.rateType === 'flat') {
    // A flat price in $/mile, so it can be compared with per-mile loads and past runs.
    const miles = plannedMiles(plannedKm)
    if (price == null || !miles) return null
    return (
      <p className="rounded-control bg-muted px-3 py-2 text-[13px] text-fg-2">
        <span className="num">
          {formatMinor(price, d.currency)} flat ≈ <b className="text-fg">{formatMinor(Math.round(perMile(price, miles)!), d.currency)}/mi</b> over {formatInt(miles)} planned mi
        </span>
        {d.currency === 'USD' ? ' (USD)' : ''}
      </p>
    )
  }
  const total = price == null ? null : priceTotal(d.rateType, price, plannedKm)
  if (!total || price == null) {
    const msg = price == null ? 'Enter the price per mile and the total is worked out for you.' : routing ? 'Working out the distance…' : 'Pick the pickup and delivery places to work out the total.'
    return <p className="rounded-control bg-muted px-3 py-2 text-[12.5px] text-fg-2">{msg}</p>
  }
  return (
    <div className="rounded-control bg-muted px-3 py-2">
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px] text-fg-2">
        <span className="num">
          {formatMinor(price, d.currency)} × {formatInt(total.quantity)} mi =
        </span>
        <span className="text-[15px] font-semibold text-fg">
          Total {formatMinor(total.totalMinor, d.currency)}
          {d.currency === 'USD' ? ' USD' : ''}
        </span>
      </p>
      <p className="mt-0.5 text-[11.5px] text-fg-3">Miles from the planned route between the two places. It updates if the places or the border crossing change.</p>
    </div>
  )
}

/** The driver's pay for this load, worked out from the rate and (per mile) the same planned miles as the price. */
function DriverPayTotal({ draft: d, plannedKm, routing }: { draft: DispatchDraft; plannedKm: number | null; routing: boolean }) {
  const pay = parseAmountInput(d.driverPay)
  if (pay == null) return null
  const miles = plannedMiles(plannedKm)
  if (d.driverPayType === 'flat')
    return miles ? (
      <p className="rounded-control bg-muted px-3 py-2 text-[13px] text-fg-2">
        <span className="num">
          {formatMinor(pay)} flat ≈ <b className="text-fg">{formatMinor(Math.round(perMile(pay, miles)!))}/mi</b> over {formatInt(miles)} planned mi
        </span>
      </p>
    ) : null
  const total = priceTotal('per_mile', pay, plannedKm)
  if (!total) return <p className="rounded-control bg-muted px-3 py-2 text-[12.5px] text-fg-2">{routing ? 'Working out the distance…' : 'Pick the pickup and delivery places to work out the driver’s pay.'}</p>
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 rounded-control bg-muted px-3 py-2 text-[13px] text-fg-2">
      <span className="num">
        {formatMinor(pay)} × {formatInt(total.quantity)} mi =
      </span>
      <span className="text-[15px] font-semibold text-fg">Driver pay {formatMinor(total.totalMinor)}</span>
    </p>
  )
}

// ---------------------------------------------------------------- dialogs

export function NewCustomerDialog({ initialName, onClose, onCreated }: { initialName: string | null; onClose: () => void; onCreated: (c: Customer) => void }) {
  const [name, setName] = useState('')
  const [currency, setCurrency] = useState<Currency>('CAD')
  const [rateType, setRateType] = useState<RateType>('flat')
  const create = useCreateCustomer()
  const id = useId()
  useEffect(() => {
    if (initialName != null) {
      setName(initialName)
      setCurrency('CAD')
      setRateType('flat')
    }
  }, [initialName])
  const submit = () =>
    create.mutate(
      { name: name.trim(), defaultCurrency: currency, defaultRateType: rateType },
      {
        onSuccess: (c) => {
          toast.success(`${c.name} added`)
          onCreated(c)
          onClose()
        },
        onError: (e) => toast.error('Could not add the customer', { description: e.message }),
      },
    )
  return (
    <Dialog open={initialName != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New customer" description="New dispatches for this customer start with these; each dispatch can still change them." className="w-[min(28rem,calc(100vw-2rem))]">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) submit()
          }}
        >
          <Field label="Name" htmlFor={id}>
            <input id={id} autoFocus className={cn(inputCls, 'border-line')} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Usually priced">
            <SegmentedControl label="Usually priced" value={rateType} onValueChange={(v) => setRateType(v as RateType)} options={RATE_TYPES.map((t) => ({ value: t, label: RATE_TYPE_LABEL[t] }))} />
          </Field>
          <Field label="Currency">
            <SegmentedControl label="Currency" value={currency} onValueChange={(v) => setCurrency(v as Currency)} options={[{ value: 'CAD', label: 'CAD' }, { value: 'USD', label: 'USD' }]} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!name.trim()} loading={create.isPending}>
              <Building2 className="size-4" /> Add customer
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
