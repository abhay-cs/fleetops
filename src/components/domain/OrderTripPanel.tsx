// The right-hand panel on an order: change one trip (or add one), its driver pay, its share of the order price and its extra
// costs / money. Shared by the List and Flow views, so both edit the same way.
import { Link } from '@tanstack/react-router'
import { Plus, Trash2, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { crossesBorder, parseAmountInput, placeName, RATE_TYPE_LABEL, tripNumberProblem } from '@shared/dispatch'
import { formatInt, formatMinor, isoDate, parseIsoDate } from '@shared/format'
import { plannedMiles } from '@shared/tripLink'
import { RATE_TYPES, type Currency, type OrderDetail, type OrderTrip, type RateType } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Checkbox } from '@/registry/components/checkbox/checkbox'
import { DatePicker } from '@/registry/components/date-picker/date-picker'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Select } from '@/registry/components/select/select'
import { EntityPicker, type EntityGroup } from '~/components/ops/EntityPicker'
import { useAddCharge, useDrivers, usePorts, useRemoveCharge, useRoutePlan, useSaveOrderTrip, useSetDeadMiles, useTripNumbers, useUnitOptions } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { DeadMilesField, deadChoiceOf, deadCorrection, type DeadChoice } from './DeadMilesField'
import { amountText, Field } from './DispatchForm'
import { PlacePicker, placeNote, usePlaces } from './PlacePicker'
import { inputCls } from './ReviewField'
import { useRemoveTrip } from './RemoveTripDialog'
import { StopList } from './Stops'

/** A new trip starts where the trip before it ends, and runs to the next trip's start (or the order's delivery). */
export interface NewTripSpot {
  afterDispatchId: string | null
  fromId: string
  toId: string
  pickupOn: string
}

interface Draft {
  originId: string | null
  destinationId: string | null
  portId: string | null
  tripNumber: string
  driverId: string | null
  unitId: string | null
  pickupOn: string
  deliveryOn: string | null
  payType: RateType
  pay: string
  payTouched: boolean
  saveRate: boolean
  shareMode: 'miles' | 'typed'
  share: string
  /** Dead miles as chosen by a person; null = automatic. */
  dead: DeadChoice | null
}

const draftOf = (t: OrderTrip): Draft => ({
  originId: t.dispatch.origin.id,
  destinationId: t.dispatch.destination.id,
  portId: t.dispatch.port?.id ?? null,
  tripNumber: t.dispatch.number,
  driverId: t.dispatch.driver?.id ?? null,
  unitId: t.dispatch.unit?.id ?? null,
  pickupOn: t.dispatch.pickupOn,
  deliveryOn: t.dispatch.deliveryOn,
  payType: t.dispatch.driverPay?.type ?? 'per_mile',
  pay: t.dispatch.driverPay ? amountText(t.dispatch.driverPay.unitPriceMinor) : '',
  payTouched: !!t.dispatch.driverPay,
  saveRate: false,
  shareMode: t.shareBp == null ? 'miles' : 'typed',
  share: t.shareBp == null ? '' : String(t.shareBp / 100),
  dead: deadChoiceOf(t.dispatch),
})

const draftNew = (s: NewTripSpot): Draft => ({ originId: s.fromId, destinationId: s.toId, portId: null, tripNumber: '', driverId: null, unitId: null, pickupOn: s.pickupOn, deliveryOn: null, payType: 'per_mile', pay: '', payTouched: false, saveRate: false, shareMode: 'miles', share: '', dead: null })

export function OrderTripPanel({ order, trip, spot, onDone }: { order: OrderDetail; trip: OrderTrip | null; spot: NewTripSpot | null; onDone: (selectId: string | null) => void }) {
  const key = trip?.dispatch.id ?? `new:${spot?.afterDispatchId ?? 'end'}`
  const [d, setD] = useState<Draft>(() => (trip ? draftOf(trip) : draftNew(spot!)))
  useEffect(() => setD(trip ? draftOf(trip) : draftNew(spot!)), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const ids = { from: useId(), to: useId(), number: useId(), truck: useId(), driver: useId(), pay: useId(), share: useId() }
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))

  const places = usePlaces(order.customers[0]?.customer.id)
  const drivers = useDrivers()
  const units = useUnitOptions()
  const ports = usePorts()
  const tripNumbers = useTripNumbers()
  const save = useSaveOrderTrip()
  const setDead = useSetDeadMiles()
  const removal = useRemoveTrip(order, () => onDone(null))
  const origin = places.placeOf(d.originId) ?? orderPlace(order, d.originId)
  const destination = places.placeOf(d.destinationId) ?? orderPlace(order, d.destinationId)
  const crosses = crossesBorder(origin, destination)
  const route = useRoutePlan(d.originId ?? undefined, d.destinationId ?? undefined, crosses ? d.portId : null)
  // A trip through stops keeps its saved miles (routed through every stop) while its ends stay the same.
  const throughStops = !!trip && trip.stops.length > 2 && d.originId === trip.dispatch.origin.id && d.destinationId === trip.dispatch.destination.id
  const km = throughStops ? trip.dispatch.plannedKm : d.originId && d.destinationId ? route.data?.km ?? trip?.dispatch.plannedKm ?? null : null
  const miles = plannedMiles(km)
  const driver = drivers.data?.find((x) => x.id === d.driverId) ?? null
  const listRate = driver?.payPerMileMinor ?? null

  // Driver pay starts from the driver's rate on the Drivers page (employees), until someone types it.
  useEffect(() => {
    if (d.payTouched) return
    setD((x) => (x.payTouched ? x : { ...x, payType: 'per_mile', pay: listRate != null ? amountText(listRate) : '' }))
  }, [listRate, d.driverId, d.payTouched])

  const payMinor = parseAmountInput(d.pay)
  const payTotal = payMinor == null ? null : d.payType === 'flat' ? payMinor : miles != null ? payMinor * miles : null
  const offerSaveRate = !!driver && d.payType === 'per_mile' && payMinor != null && payMinor !== listRate

  // The order's own stops first, so a yard or the delivery is one click.
  const stops = new Map([order.origin, order.destination, ...order.trips.flatMap((t) => [t.dispatch.origin, t.dispatch.destination])].map((l) => [l.id, l]))
  const stopGroups: EntityGroup[] = [{ heading: 'On this order', options: [...stops.values()].map((l) => ({ value: l.id, label: placeName(l), sub: l.address, keywords: [l.city, l.region] })) }]
  const driverGroups: EntityGroup[] = [
    {
      heading: 'Drivers',
      options: (drivers.data ?? [])
        .filter((x) => x.status === 'active')
        .map((x) => ({ value: x.id, label: x.name, sub: x.employment === 'owner_operator' ? 'Owner-operator' : x.employment === 'employee' ? 'Employee' : undefined, keywords: x.aliases })),
    },
  ]
  const unitGroups: EntityGroup[] = [{ heading: 'Trucks', options: (units.data ?? []).filter((u) => u.kind === 'truck' && u.status === 'active').map((u) => ({ value: u.id, label: u.unitNumber, sub: [u.make, u.modelYear].filter(Boolean).join(' · ') || undefined })) }]

  const numberIssue = tripNumberProblem(d.tripNumber)
  const shareValue = d.shareMode === 'typed' ? Number(d.share.replace(',', '.')) : null
  const shareIssue = d.shareMode === 'typed' && (!Number.isFinite(shareValue) || shareValue! < 0 || shareValue! > 100) ? 'Type a share between 0 and 100%.' : null

  const locked = trip?.dispatch.actual?.reviewStatus === 'approved'
  const submit = () => {
    if (Object.values(pending).some(Boolean)) return toast.message('Putting the address on the map… try again in a second.')
    if (!d.originId || !d.destinationId) return toast.error('Pick where the trip starts and ends.')
    if (numberIssue || shareIssue) return toast.error(numberIssue ?? shareIssue!)
    save.mutate(
      {
        orderId: order.id,
        dispatchId: trip?.dispatch.id,
        input: {
          originId: d.originId,
          destinationId: d.destinationId,
          portId: crosses ? d.portId : null,
          tripNumber: d.tripNumber.trim() || null,
          driverId: d.driverId,
          unitId: d.unitId,
          pickupOn: d.pickupOn,
          deliveryOn: d.deliveryOn,
          driverPayType: payMinor != null ? d.payType : null,
          driverPayMinor: payMinor,
          saveDriverRate: offerSaveRate && d.saveRate,
          sharePercent: shareValue,
          afterDispatchId: trip ? undefined : spot?.afterDispatchId ?? null,
        },
      },
      {
        onSuccess: async (o) => {
          const added = trip ? trip.dispatch.id : o.trips.find((t) => !order.trips.some((x) => x.dispatch.id === t.dispatch.id))?.dispatch.id ?? null
          const correction = locked ? null : deadCorrection(d.dead, trip ? deadChoiceOf(trip.dispatch) : null, d.unitId)
          if (added && correction) {
            try {
              await setDead.mutateAsync({ id: added, input: correction })
            } catch (err) {
              toast.error('The trip is saved, but its dead miles were not changed', { description: err instanceof Error ? err.message : undefined })
              return onDone(added)
            }
          }
          toast.success(trip ? `Trip ${trip.dispatch.number} saved` : 'Trip added')
          onDone(added)
        },
        onError: (err) => toast.error('Could not save the trip', { description: err.message }),
      },
    )
  }

  const removeTrip = () => trip && removal.ask(trip.dispatch.id)

  const sheet = trip?.dispatch.actual
  return (
    <div className="flex min-w-0 flex-col rounded-panel border border-line bg-surface">
      <header className="flex items-center gap-2 border-b border-line-subtle px-4 py-3">
        <h2 className="num text-[15px] font-semibold">{trip ? `Trip ${trip.dispatch.number}` : 'New trip'}</h2>
        {sheet && <span className="rounded-full bg-approved-bg px-2 py-0.5 text-[11px] font-medium text-approved">{sheet.reviewStatus === 'approved' ? 'Sheet approved' : 'Sheet in'}</span>}
        {trip && (
          <Button type="button" size="sm" variant="ghost" className="ml-auto text-error" onClick={removeTrip} loading={removal.pending}>
            <Trash2 className="size-4" /> Remove
          </Button>
        )}
        {!trip && (
          <Button type="button" size="sm" variant="ghost" className="ml-auto" aria-label="Close" onClick={() => onDone(null)}>
            <X className="size-4" />
          </Button>
        )}
      </header>
      <div className="grid gap-4 p-4">
        {trip && (trip.stops.length > 2 || trip.otherOrders.length > 0) && (
          <div className="grid gap-3 rounded-control border border-line-subtle p-3">
            {trip.stops.length > 0 && (
              <div>
                <p className="mb-1.5 text-[12px] font-medium text-fg-2">Stops on this trip</p>
                <StopList stops={trip.stops} orderId={order.id} />
              </div>
            )}
            {trip.otherOrders.length > 0 && (
              <div className="grid gap-1.5 border-t border-line-subtle pt-2.5 text-[13px]">
                <p className="text-[12px] font-medium text-fg-2">Also carries</p>
                {trip.otherOrders.map((o) => (
                  <Link key={o.id} to="/orders/$orderId" params={{ orderId: o.id }} className="w-fit text-accent hover:underline">
                    Order {o.number ?? '(no number)'}
                  </Link>
                ))}
                <p className="flex justify-between gap-3">
                  <span>This order’s share of the trip</span>
                  <span className="num font-medium">{formatMinor(trip.shareCadMinor)}</span>
                </p>
                <p className="text-[12px] text-fg-3">The trip’s costs are shared by each order’s share.</p>
                {trip.dispatch.actual?.reviewStatus !== 'approved' && (
                  <Button type="button" size="sm" variant="ghost" className="w-fit text-error" onClick={removeTrip}>
                    Take order {order.number ?? ''} off this trip
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
          <Field label="From" htmlFor={ids.from} note={placeNote(origin, !!pending.from)}>
            <PlacePicker id={ids.from} value={d.originId} onChange={(v) => set({ originId: v })} places={places} extraGroups={stopGroups} onPendingChange={(p) => setPending((x) => ({ ...x, from: p }))} />
          </Field>
          <Field label="To" htmlFor={ids.to} note={placeNote(destination, !!pending.to)}>
            <PlacePicker id={ids.to} value={d.destinationId} onChange={(v) => set({ destinationId: v })} places={places} extraGroups={stopGroups} onPendingChange={(p) => setPending((x) => ({ ...x, to: p }))} />
          </Field>
        </div>
        {crosses && <Select label="Port of entry" placeholder="Pick the crossing…" value={d.portId ?? ''} onValueChange={(v) => set({ portId: v })} options={(ports.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Trip number" htmlFor={ids.number} error={numberIssue ?? undefined} note={trip ? 'Goes on the envelope.' : tripNumbers.data ? `Blank = next number, ${tripNumbers.data.next}.` : 'Blank = the next number.'}>
            <input id={ids.number} inputMode="numeric" autoComplete="off" className={cn(inputCls, 'num', numberIssue ? 'border-error' : 'border-line')} value={d.tripNumber} onChange={(e) => set({ tripNumber: e.target.value })} placeholder={tripNumbers.data ? `${tripNumbers.data.next} (next)` : ''} />
          </Field>
          <Field label="Planned miles" note={route.isFetching ? 'Working out the route…' : 'From the truck route.'}>
            <p className="num flex h-9 items-center text-[14px] font-medium">{miles != null ? `${formatInt(miles)} mi` : '—'}</p>
          </Field>
          <Field label="Truck" htmlFor={ids.truck}>
            <EntityPicker id={ids.truck} value={d.unitId} groups={unitGroups} placeholder="Truck…" onChange={(v) => set({ unitId: v })} />
          </Field>
          <Field label="Driver" htmlFor={ids.driver}>
            <EntityPicker id={ids.driver} value={d.driverId} groups={driverGroups} placeholder="Driver…" onChange={(v) => set({ driverId: v, payTouched: false })} />
          </Field>
        </div>
        {!locked && (
          <DeadMilesField
            key={key}
            unitId={d.unitId}
            originId={d.originId}
            destinationId={d.destinationId}
            pickupOn={d.pickupOn}
            deliveryOn={d.deliveryOn}
            driverId={d.driverId}
            dispatchId={trip?.dispatch.id}
            customerId={order.customers[0]?.customer.id}
            choice={d.dead}
            onChange={(dead) => set({ dead })}
            onPendingChange={(p) => setPending((x) => ({ ...x, dead: p }))}
          />
        )}

        <div className="grid gap-2 rounded-control bg-muted p-3">
          <p className="flex items-center gap-2 text-[13px] font-medium">
            Driver pay
            {driver?.employment === 'owner_operator' && <span className="rounded-full bg-info-bg px-2 py-0.5 text-[11px] font-medium text-info">Owner-operator</span>}
          </p>
          <div className="grid gap-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
            <SegmentedControl label="Driver pay" value={d.payType} onValueChange={(v) => set({ payType: v as RateType, payTouched: true })} options={RATE_TYPES.map((t) => ({ value: t, label: RATE_TYPE_LABEL[t] }))} />
            <div className="relative">
              <input
                id={ids.pay}
                aria-label="Driver pay"
                inputMode="decimal"
                autoComplete="off"
                placeholder={d.payType === 'flat' ? '0.00' : 'e.g. 0.60'}
                className={cn(inputCls, 'num border-line text-right', d.payType === 'per_mile' && 'pr-14')}
                value={d.pay}
                onChange={(e) => set({ pay: e.target.value, payTouched: true })}
                onBlur={() => {
                  const m = parseAmountInput(d.pay)
                  if (m != null) set({ pay: amountText(m) })
                }}
              />
              {d.payType === 'per_mile' && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[12px] text-fg-3">/ mile</span>}
            </div>
          </div>
          <p className="text-[12px] text-fg-3">
            {payTotal != null ? (
              <span className="num">
                {d.payType === 'per_mile' && miles != null ? `${formatMinor(payMinor)} × ${formatInt(miles)} mi = ` : ''}
                <b className="font-medium text-fg">{formatMinor(payTotal)}</b>
              </span>
            ) : driver ? (
              listRate != null ? `${driver.name}’s rate on the Drivers page is ${formatMinor(listRate)}/mi.` : `No rate for ${driver.name} on the Drivers page yet.`
            ) : (
              'Pick the driver first.'
            )}
          </p>
          {offerSaveRate && driver && <Checkbox checked={d.saveRate} onCheckedChange={(c) => set({ saveRate: c === true })} label={`Make ${formatMinor(payMinor!)}/mi ${driver.name}’s rate on the Drivers page`} />}
        </div>

        <div className="grid gap-2">
          <p className="text-[13px] font-medium">Share of the order price</p>
          <div className="grid gap-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
            <SegmentedControl label="Share of the order price" value={d.shareMode} onValueChange={(v) => set({ shareMode: v as Draft['shareMode'] })} options={[{ value: 'miles', label: 'By miles' }, { value: 'typed', label: 'Set %' }]} />
            {d.shareMode === 'typed' && (
              <div className="relative">
                <input id={ids.share} aria-label="Share percent" inputMode="decimal" className={cn(inputCls, 'num pr-8 text-right', shareIssue ? 'border-error' : 'border-line')} value={d.share} onChange={(e) => set({ share: e.target.value })} placeholder="e.g. 60" />
                <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[12px] text-fg-3">%</span>
              </div>
            )}
          </div>
          {trip && <p className="num text-[12px] text-fg-3">Now {formatMinor(trip.shareCadMinor)} of {formatMinor(order.money.priceCadMinor)}.</p>}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <DatePicker label="Planned start" value={d.pickupOn ? parseIsoDate(d.pickupOn) : undefined} onChange={(v) => set({ pickupOn: v ? isoDate(v) : '' })} showToday />
          <DatePicker label="Planned end" placeholder="Not set" value={d.deliveryOn ? parseIsoDate(d.deliveryOn) : undefined} minDate={d.pickupOn ? parseIsoDate(d.pickupOn) : undefined} onChange={(v) => set({ deliveryOn: v ? isoDate(v) : null })} />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={submit} loading={save.isPending || setDead.isPending}>
            {trip ? 'Save trip' : 'Add trip'}
          </Button>
          {trip && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setD(draftOf(trip))}>
              Undo changes
            </Button>
          )}
        </div>

        {trip && <TripMoney order={order} trip={trip} />}
        {trip && <Charges order={order} trip={trip} />}
      </div>
      {removal.dialog}
    </div>
  )
}

const orderPlace = (o: OrderDetail, id: string | null) => (id ? ([o.origin, o.destination, ...o.trips.flatMap((t) => [t.dispatch.origin, t.dispatch.destination])].find((l) => l.id === id) ?? null) : null)

/** The trip's margin for this order, line by line. */
function TripMoney({ order, trip: t }: { order: OrderDetail; trip: OrderTrip }) {
  const fuelLabel = t.fuelSource === 'card' ? 'Fuel (card)' : t.fuelSource === 'estimate' ? `Fuel (estimate${t.ownerOperator ? ', owner-operator: to confirm' : ''})` : 'Fuel'
  const rows: [string, number | null, boolean?][] = [
    ['Share of order price', t.shareCadMinor],
    ...(t.extraMoneyCadMinor ? ([['Extra money', t.extraMoneyCadMinor]] as [string, number][]) : []),
    ['Driver pay', t.driverPayCadMinor == null ? null : -t.driverPayCadMinor],
    [fuelLabel, -t.fuelCadMinor],
    ...(t.tollsOtherCadMinor ? ([['Tolls and other (trip sheet)', -t.tollsOtherCadMinor]] as [string, number][]) : []),
    ...(t.chargesCadMinor ? ([['Extra costs', -t.chargesCadMinor]] as [string, number][]) : []),
    ...(t.deadMilesCadMinor ? ([[`Dead miles to this pickup${t.deadMilesSource === 'estimate' ? ' (estimate)' : ''}`, -t.deadMilesCadMinor]] as [string, number][]) : []),
  ]
  return (
    <div className="grid gap-1 rounded-control bg-muted p-3 text-[12.5px] text-fg-2">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3">
          <span>{k}</span>
          <span className="num">{v == null ? 'not set' : formatMinor(v)}</span>
        </div>
      ))}
      <div className="mt-1 flex justify-between gap-3 border-t border-line pt-1.5 font-semibold text-fg">
        <span>Trip margin</span>
        <span className={cn('num', (t.marginCadMinor ?? 0) < 0 && 'text-error')}>{formatMinor(t.marginCadMinor)}</span>
      </div>
      {t.fuelSource === 'estimate' && order.fuelEstimatePerKmMinor != null && <p className="mt-1 text-[11.5px] text-fg-3">Fuel is estimated from planned km and this month’s Petro-Pass price until the trip sheet is in.</p>}
    </div>
  )
}

const COST_CHIPS = ['Yard handling', 'Lumper', 'Permit', 'Other']
const MONEY_CHIPS = ['Detention billed', 'Extra stop billed', 'Other']

/** Extra costs dispatch knows about, and money billed on top. Saved straight away. */
function Charges({ order, trip }: { order: OrderDetail; trip: OrderTrip }) {
  const add = useAddCharge()
  const remove = useRemoveCharge()
  const [adding, setAdding] = useState<{ kind: 'cost' | 'money'; label: string; amount: string; currency: Currency } | null>(null)
  const submit = () => {
    if (!adding) return
    const amount = parseAmountInput(adding.amount)
    if (!adding.label.trim() || amount == null) return toast.error('Give it a name and an amount.')
    add.mutate(
      { orderId: order.id, dispatchId: trip.dispatch.id, input: { kind: adding.kind, label: adding.label.trim(), amountMinor: amount, currency: adding.currency } },
      { onSuccess: () => setAdding(null), onError: (err) => toast.error('Could not add it', { description: err.message }) },
    )
  }
  const list = (kind: 'cost' | 'money') => trip.charges.filter((c) => c.kind === kind)
  const section = (kind: 'cost' | 'money', title: string, chips: string[], hint: string) => (
    <div className="grid gap-2">
      <p className="text-[13px] font-medium">{title}</p>
      {list(kind).length ? (
        <ul className="grid gap-1">
          {list(kind).map((c) => (
            <li key={c.id} className="flex items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <span className="num">
                {formatMinor(c.money.amountOriginalMinor, c.money.currencyOriginal ?? 'CAD')}
                {c.money.currencyOriginal === 'USD' ? ' USD' : ''}
              </span>
              <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${c.label}`} onClick={() => remove.mutate({ orderId: order.id, chargeId: c.id })}>
                <X className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] text-fg-3">None.</p>
      )}
      {adding?.kind === kind ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
          <input aria-label="What it is" className={cn(inputCls, 'border-line')} value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} />
          <input aria-label="Amount" autoFocus inputMode="decimal" placeholder="0.00" className={cn(inputCls, 'num border-line text-right')} value={adding.amount} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          <SegmentedControl label="Currency" value={adding.currency} onValueChange={(v) => setAdding({ ...adding, currency: v as Currency })} options={[{ value: 'CAD', label: 'CAD' }, { value: 'USD', label: 'USD' }]} />
          <div className="flex gap-2 sm:col-span-3">
            <Button type="button" size="sm" onClick={submit} loading={add.isPending}>
              Add
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((label) => (
            <button key={label} type="button" className="rounded-full border border-dashed border-line-strong px-2.5 py-0.5 text-[12px] text-fg-2 hover:border-accent hover:text-accent" onClick={() => setAdding({ kind, label: label === 'Other' ? '' : label, amount: '', currency: 'CAD' })}>
              <Plus className="mr-0.5 inline size-3" />
              {label}
            </button>
          ))}
        </div>
      )}
      <p className="text-[11.5px] text-fg-3">{hint}</p>
    </div>
  )
  return (
    <>
      {section('cost', 'Extra costs on this trip', COST_CHIPS, 'Tolls and expenses written on the envelope come in with the trip sheet; add them here only if they’re not on it.')}
      {section('money', 'Extra money on this trip', MONEY_CHIPS, 'Money the customer pays on top of the order price. Adds to the order’s revenue.')}
    </>
  )
}

