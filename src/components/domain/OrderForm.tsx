// New / edit order: the TMS order number, where it goes, when, and who pays what. Trips are added on the order page.
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { crossesBorder, parseAmountInput, priceTotal, pricingProblem, RATE_TYPE_LABEL } from '@shared/dispatch'
import { formatInt, formatMinor, isoDate, parseIsoDate } from '@shared/format'
import { orderNumberProblem } from '@shared/orders'
import { MAX_ORDER_STOPS, STOP_KIND_LABEL, STOP_KINDS } from '@shared/stops'
import { RATE_TYPES, type Currency, type Location, type Order, type OrderDetail, type OrderInput, type RateType, type StopKind } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { DatePicker } from '@/registry/components/date-picker/date-picker'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Select } from '@/registry/components/select/select'
import { EntityPicker } from '~/components/ops/EntityPicker'
import { useCustomers, useLaneHistory, usePorts, useRoutePlan, useSaveOrder } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { DistancePanel, LaneRatesPanel, PlanMap, toPlannedRoute } from './DispatchContext'
import { amountText, Field, Legend, NewCustomerDialog } from './DispatchForm'
import { PlacePicker, placeNote, usePlaces } from './PlacePicker'
import { inputCls } from './ReviewField'
import { StopDot } from './Stops'

interface Line {
  key: string
  id: string | null
  customerId: string | null
  rateType: RateType
  price: string
  currency: Currency
}

interface StopRow {
  key: string
  id: string | null
  kind: StopKind
  locationId: string | null
  stopOn: string | null
}

const newLine = (over: Partial<Line> = {}): Line => ({ key: crypto.randomUUID(), id: null, customerId: null, rateType: 'flat', price: '', currency: 'CAD', ...over })

export function OrderForm({ order, onSaved, onCancel }: { order?: Order; onSaved: (o: OrderDetail) => void; onCancel: () => void }) {
  const ids = { number: useId(), origin: useId(), destination: useId() }
  const [number, setNumber] = useState(order?.number ?? '')
  const [originId, setOrigin] = useState<string | null>(order?.origin.id ?? null)
  const [destinationId, setDestination] = useState<string | null>(order?.destination.id ?? null)
  const [portId, setPort] = useState<string | null>(order?.port?.id ?? null)
  const [pickupOn, setPickup] = useState(order?.pickupOn ?? isoDate(new Date()))
  const [deliveryOn, setDelivery] = useState<string | null>(order?.deliveryOn ?? null)
  const [lines, setLines] = useState<Line[]>(() =>
    order?.customers.length
      ? order.customers.map((c) => newLine({ id: c.id, customerId: c.customer.id, rateType: c.pricing.type, price: amountText(c.pricing.unitPriceMinor), currency: c.rate.currencyOriginal ?? 'CAD' }))
      : [newLine()],
  )
  const [stops, setStops] = useState<StopRow[]>(() => (order?.stops ?? []).map((st) => ({ key: crypto.randomUUID(), id: st.id, kind: st.kind, locationId: st.location.id, stopOn: st.stopOn })))
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [newCustomerFor, setNewCustomerFor] = useState<{ key: string; name: string } | null>(null)
  const [tried, setTried] = useState(false)

  const customers = useCustomers()
  const ports = usePorts()
  const places = usePlaces(lines[0]?.customerId)
  const save = useSaveOrder()
  const origin = places.placeOf(originId)
  const destination = places.placeOf(destinationId)
  const crosses = crossesBorder(origin, destination)
  const via = stops.map((st) => st.locationId).filter((x): x is string => !!x)
  const stopPlaces = via.map((id) => places.placeOf(id)).filter((x): x is Location => !!x)
  const route = useRoutePlan(originId ?? undefined, destinationId ?? undefined, crosses ? portId : null, via)
  const plannedKm = originId && destinationId ? route.data?.km ?? null : null
  const port = crosses ? ports.data?.find((p) => p.id === portId) ?? null : null
  // The right-hand column, as on New dispatch: the route on the map, its distance, and past rates on this lane for the first customer.
  const firstCustomer = customers.data?.find((c) => c.id === lines[0]?.customerId) ?? null
  const lane = useLaneHistory(originId ?? undefined, destinationId ?? undefined, crosses ? portId : null, firstCustomer?.id)
  const planned = toPlannedRoute(route.data, origin, destination, port, stopPlaces)
  const placing = route.isFetching || Object.values(pending).some(Boolean)
  const routePlaces = origin && destination ? [origin, ...stopPlaces, destination] : []
  const legNames = routePlaces.slice(1).map((p, i) => `${routePlaces[i]!.city} → ${p.city}`)
  const setStop = (key: string, patch: Partial<StopRow>) => setStops((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  const moveStop = (i: number, by: -1 | 1) =>
    setStops((xs) => {
      const out = [...xs]
      const [x] = out.splice(i, 1)
      out.splice(i + by, 0, x!)
      return out
    })

  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  const errors: Record<string, string> = {}
  const numberIssue = orderNumberProblem(number)
  if (numberIssue) errors.number = numberIssue
  if (!originId && !pending.origin) errors.origin = 'Pick where the order is picked up.'
  if (!destinationId && !pending.destination) errors.destination = 'Pick where it is delivered.'
  if (originId && originId === destinationId) errors.destination = 'Pickup and delivery are the same place.'
  if (crosses && !portId) errors.port = 'This order crosses the border: pick the crossing.'
  if (deliveryOn && deliveryOn < pickupOn) errors.delivery = 'Delivery is before pickup.'
  const chain = [originId, ...stops.map((st) => st.locationId), destinationId]
  stops.forEach((st, i) => {
    if (!st.locationId && !pending[`s:${st.key}`]) errors[`s:${st.key}`] = 'Pick the place for this stop, or remove it.'
    else if (st.locationId && (st.locationId === chain[i] || st.locationId === chain[i + 2])) errors[`s:${st.key}`] = 'Same place as the stop next to it.'
    else if (st.stopOn && (st.stopOn < pickupOn || (deliveryOn && st.stopOn > deliveryOn))) errors[`s:${st.key}`] = 'Dated outside pickup → delivery.'
  })
  for (const l of lines) {
    if (!l.customerId) errors[`c:${l.key}`] = 'Pick the customer.'
    const issue = pricingProblem(l.rateType, parseAmountInput(l.price), plannedKm)
    if (issue) errors[`p:${l.key}`] = issue
  }
  const shown = tried ? errors : {}

  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    setTried(true)
    if (Object.values(pending).some(Boolean)) return toast.message('Putting the address on the map… try again in a second.')
    if (Object.keys(errors).length) return toast.error('Some fields need attention', { description: Object.values(errors)[0] })
    const input: OrderInput = {
      number: number.trim(),
      originId: originId!,
      destinationId: destinationId!,
      portId: crosses ? portId : null,
      pickupOn,
      deliveryOn,
      customers: lines.map((l) => ({ id: l.id, customerId: l.customerId!, rateType: l.rateType, unitPriceMinor: parseAmountInput(l.price)!, currency: l.currency })),
      stops: stops.map((st) => ({ id: st.id, kind: st.kind, locationId: st.locationId!, stopOn: st.stopOn })),
    }
    save.mutate({ id: order?.id, input }, { onSuccess: onSaved, onError: (err) => toast.error('Could not save the order', { description: err.message }) })
  }

  const customerGroups = [{ heading: 'Customers', options: (customers.data ?? []).map((c) => ({ value: c.id, label: c.name, sub: c.defaultCurrency })) }]
  const totals = lines.map((l) => {
    const p = parseAmountInput(l.price)
    return p == null ? null : priceTotal(l.rateType, p, plannedKm)
  })

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(24rem,0.85fr)] xl:items-start">
      <form className="flex min-w-0 flex-col rounded-panel border border-line bg-surface" onSubmit={submit} noValidate aria-label={order ? 'Edit order' : 'New order'}>
        <div className="space-y-6 p-4">
          <fieldset>
            <Legend>Order</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="TMS order number" htmlFor={ids.number} error={shown.number} note="Exactly as in TMS.">
                <input id={ids.number} autoFocus={!order} autoComplete="off" className={cn(inputCls, 'num', shown.number ? 'border-error' : 'border-line')} value={number} onChange={(e) => setNumber(e.target.value)} placeholder="e.g. 89129" />
              </Field>
            </div>
          </fieldset>

          <fieldset>
            <Legend aside={crosses ? 'Crosses the border' : undefined}>Where</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Pickup" htmlFor={ids.origin} error={shown.origin} note={placeNote(origin, !!pending.origin)}>
                <PlacePicker id={ids.origin} value={originId} onChange={setOrigin} places={places} invalid={!!shown.origin} onPendingChange={(p) => setPending((x) => ({ ...x, origin: p }))} />
              </Field>
              <Field label="Delivery" htmlFor={ids.destination} error={shown.destination} note={placeNote(destination, !!pending.destination)}>
                <PlacePicker id={ids.destination} value={destinationId} onChange={setDestination} places={places} invalid={!!shown.destination} onPendingChange={(p) => setPending((x) => ({ ...x, destination: p }))} />
              </Field>
              {crosses && (
                <div className="grid gap-1 sm:col-span-2">
                  <Select label="Port of entry" placeholder="Pick the crossing…" value={portId ?? ''} onValueChange={setPort} options={(ports.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
                  {shown.port && <p className="text-[12px] text-error">{shown.port}</p>}
                </div>
              )}
              <div className="grid gap-2 sm:col-span-2">
                {stops.length > 0 && (
                  <ol className="grid gap-2" aria-label="Stops between pickup and delivery">
                    {stops.map((st, i) => (
                      <li key={st.key} className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2.5 gap-y-2 rounded-control border border-line-subtle p-2.5">
                        <span className="flex h-9 items-center">
                          <StopDot n={i + 2} kind={st.kind} />
                        </span>
                        <div className="grid min-w-0 gap-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
                          <SegmentedControl label={`Stop ${i + 2}`} value={st.kind} onValueChange={(v) => setStop(st.key, { kind: v as StopKind })} options={STOP_KINDS.map((k) => ({ value: k, label: STOP_KIND_LABEL[k] }))} />
                          <div className="grid min-w-0 gap-1">
                            <PlacePicker
                              id={`stop-${st.key}`}
                              value={st.locationId}
                              onChange={(v) => setStop(st.key, { locationId: v })}
                              places={places}
                              invalid={!!shown[`s:${st.key}`]}
                              onPendingChange={(p) => setPending((x) => ({ ...x, [`s:${st.key}`]: p }))}
                            />
                            {shown[`s:${st.key}`] && <p className="text-[12px] text-error">{shown[`s:${st.key}`]}</p>}
                          </div>
                          <div className="sm:col-span-2 sm:max-w-56">
                            <DatePicker
                              label="Date (optional)"
                              placeholder="Not set"
                              value={st.stopOn ? parseIsoDate(st.stopOn) : undefined}
                              minDate={pickupOn ? parseIsoDate(pickupOn) : undefined}
                              maxDate={deliveryOn ? parseIsoDate(deliveryOn) : undefined}
                              onChange={(v) => setStop(st.key, { stopOn: v ? isoDate(v) : null })}
                            />
                          </div>
                        </div>
                        <span className="flex h-9 items-center gap-0.5">
                          {stops.length > 1 && (
                            <>
                              <Button type="button" size="sm" variant="ghost" aria-label={`Move stop ${i + 2} up`} disabled={i === 0} onClick={() => moveStop(i, -1)}>
                                <ArrowUp className="size-4" />
                              </Button>
                              <Button type="button" size="sm" variant="ghost" aria-label={`Move stop ${i + 2} down`} disabled={i === stops.length - 1} onClick={() => moveStop(i, 1)}>
                                <ArrowDown className="size-4" />
                              </Button>
                            </>
                          )}
                          <Button type="button" size="sm" variant="ghost" aria-label={`Remove stop ${i + 2}`} onClick={() => setStops((xs) => xs.filter((x) => x.key !== st.key))}>
                            <X className="size-4" />
                          </Button>
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={stops.length >= MAX_ORDER_STOPS - 2}
                    onClick={() => setStops((xs) => [...xs, { key: crypto.randomUUID(), id: null, kind: 'drop', locationId: null, stopOn: null }])}
                  >
                    <Plus className="size-4" /> Add a stop
                  </Button>
                  <span className="text-[12px] text-fg-3">{stops.length ? `Pickup, ${stops.length} ${stops.length === 1 ? 'stop' : 'stops'}, delivery: in the order the truck goes.` : 'For a pick-up or drop between pickup and delivery.'}</span>
                </div>
              </div>
              {plannedKm != null && (
                <p className="text-[12.5px] text-fg-2 sm:col-span-2">
                  Planned route{stops.length ? ' through every stop' : ''}: <b className="num font-medium text-fg">{formatInt(Math.round(plannedKm / 1.609344))} mi</b> ({formatInt(plannedKm)} km)
                </p>
              )}
            </div>
          </fieldset>

          <fieldset>
            <Legend>Dates</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <DatePicker label="Planned pickup" value={pickupOn ? parseIsoDate(pickupOn) : undefined} onChange={(v) => setPickup(v ? isoDate(v) : '')} showToday />
              <div className="grid gap-1">
                <DatePicker label="Deliver by" placeholder="Not set" value={deliveryOn ? parseIsoDate(deliveryOn) : undefined} minDate={pickupOn ? parseIsoDate(pickupOn) : undefined} onChange={(v) => setDelivery(v ? isoDate(v) : null)} />
                {shown.delivery && <p className="text-[12px] text-error">{shown.delivery}</p>}
              </div>
            </div>
          </fieldset>

          <fieldset>
            <Legend>Customers and prices</Legend>
            <div className="grid gap-3">
              {lines.map((l, i) => (
                <div key={l.key} className="grid gap-3 rounded-control border border-line-subtle p-3 sm:grid-cols-[minmax(0,1.4fr)_auto_minmax(0,1fr)_auto_auto] sm:items-start">
                  <Field label={lines.length > 1 ? `Customer ${i + 1}` : 'Customer'} error={shown[`c:${l.key}`]}>
                    <EntityPicker
                      value={l.customerId}
                      groups={customerGroups}
                      placeholder="Type a customer name…"
                      invalid={!!shown[`c:${l.key}`]}
                      onChange={(id) => {
                        const c = customers.data?.find((x) => x.id === id)
                        setLine(l.key, { customerId: id, ...(c && !l.price.trim() ? { currency: c.defaultCurrency, rateType: c.defaultRateType } : {}) })
                      }}
                      create={{ label: (q) => (q ? `Add customer “${q}”` : 'Add a new customer'), onSelect: (q) => setNewCustomerFor({ key: l.key, name: q }) }}
                    />
                  </Field>
                  <Field label="Priced">
                    <SegmentedControl label="Priced" value={l.rateType} onValueChange={(v) => setLine(l.key, { rateType: v as RateType })} options={RATE_TYPES.map((t) => ({ value: t, label: RATE_TYPE_LABEL[t] }))} />
                  </Field>
                  <Field
                    label={l.rateType === 'flat' ? 'Price' : 'Price per mile'}
                    error={shown[`p:${l.key}`]}
                    note={l.rateType === 'per_mile' && totals[i] ? <span className="num">× {formatInt(totals[i]!.quantity)} mi = {formatMinor(totals[i]!.totalMinor, l.currency)}</span> : undefined}
                  >
                    <input
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={l.rateType === 'flat' ? '0.00' : 'e.g. 2.85'}
                      className={cn(inputCls, 'num text-right', shown[`p:${l.key}`] ? 'border-error' : 'border-line')}
                      value={l.price}
                      onChange={(e) => setLine(l.key, { price: e.target.value })}
                      onBlur={() => {
                        const m = parseAmountInput(l.price)
                        if (m != null) setLine(l.key, { price: amountText(m) })
                      }}
                    />
                  </Field>
                  <Field label="Currency">
                    <SegmentedControl label="Currency" value={l.currency} onValueChange={(v) => setLine(l.key, { currency: v as Currency })} options={[{ value: 'CAD', label: 'CAD' }, { value: 'USD', label: 'USD' }]} />
                  </Field>
                  <div className="sm:pt-7">
                    {lines.length > 1 && (
                      <Button type="button" size="sm" variant="ghost" aria-label="Remove this customer" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        <X className="size-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="ghost" onClick={() => setLines((ls) => [...ls, newLine()])}>
                  <Plus className="size-4" /> Add another customer
                </Button>
                <span className="ml-auto text-[13px] text-fg-2">
                  {(['CAD', 'USD'] as const)
                    .map((cur) => ({ cur, sum: lines.reduce((s, l, i) => s + (l.currency === cur && totals[i] ? totals[i]!.totalMinor : 0), 0) }))
                    .filter((x) => x.sum > 0)
                    .map((x) => `${formatMinor(x.sum, x.cur)}${x.cur === 'USD' ? ' USD' : ''}${plannedKm ? ` (${formatMinor(Math.round(x.sum / (plannedKm / 1.609344)), x.cur)}/mi)` : ''}`)
                    .join(' + ') || null}
                  {lines.some((l) => l.currency === 'USD') && <span className="text-fg-3"> · USD converted at the Bank of Canada rate on the pickup date</span>}
                </span>
              </div>
            </div>
          </fieldset>
        </div>
        <footer className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-b-panel border-t border-line bg-muted px-4 py-2.5">
          <Button type="submit" size="sm" loading={save.isPending}>
            {order ? 'Save changes' : 'Save order'}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          {!order && <span className="ml-auto text-[12px] text-fg-3">Trips are added on the order once it’s saved.</span>}
        </footer>
        <NewCustomerDialog
          initialName={newCustomerFor?.name ?? null}
          onClose={() => setNewCustomerFor(null)}
          onCreated={(c) => newCustomerFor && setLine(newCustomerFor.key, { customerId: c.id, currency: c.defaultCurrency, rateType: c.defaultRateType })}
        />
      </form>
      <aside className="min-w-0 space-y-4 xl:sticky xl:top-4" aria-label="Route and past rates">
        <PlanMap planned={planned} loading={placing} className="h-64 xl:h-72" />
        <DistancePanel plan={origin && destination ? route.data : null} loading={placing} legNames={legNames} />
        {stops.length ? (
          <p className="rounded-panel border border-line bg-surface px-4 py-3 text-[12.5px] text-fg-2">Past rates are for straight {origin?.city ?? 'pickup'} → {destination?.city ?? 'delivery'} trips, so they aren’t shown for an order with stops.</p>
        ) : (
          <LaneRatesPanel lane={origin && destination ? lane.data : null} km={route.data?.km} customerName={firstCustomer?.name} loading={lane.isFetching} />
        )}
      </aside>
    </div>
  )
}
