import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, Pencil, Plus, Truck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { formatInt, formatMinor } from '@shared/format'
import { plannedMiles } from '@shared/tripLink'
import type { OrderDetail } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { OrderStatusBadge, OrdersOff } from '~/components/domain/OrderBits'
import { OrderFlow } from '~/components/domain/OrderFlow'
import { OrderTripPanel, type NewTripSpot } from '~/components/domain/OrderTripPanel'
import { OrderTrips } from '~/components/domain/OrderTrips'
import { useRemoveTrip } from '~/components/domain/RemoveTripDialog'
import { StopStrip } from '~/components/domain/Stops'
import { TripPicker } from '~/components/domain/TripPicker'
import { isFailed, LoadFailed, Loading, ProfileSkeleton } from '~/components/ops/Loading'
import { Money } from '~/components/ops/Money'
import { Page, PageHeader, Panel } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { useOrder, useOrdersSetting } from '~/lib/queries'
import { cn } from '~/lib/utils'

const search = z.object({ add: z.enum(['end']).optional().catch(undefined), trip: z.string().optional().catch(undefined) })

export const Route = createFileRoute('/orders/$orderId/')({ validateSearch: search, component: OrderPage })

type View = 'list' | 'flow'
const VIEW_KEY = 'fleet-order-view'
const readView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'flow' ? 'flow' : 'list'
  } catch {
    return 'list'
  }
}

function OrderPage() {
  const { orderId } = Route.useParams()
  const setting = useOrdersSetting()
  const q = useOrder(orderId)
  if (setting.data && !setting.data.enabled) return <OrdersOff />
  return (
    <Page>
      <Link to="/orders" className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
        <ArrowLeft className="size-4" /> Orders
      </Link>
      {isFailed(q) ? (
        <LoadFailed query={q} what="this order" record className="rounded-panel border border-line bg-surface" />
      ) : !q.data ? (
        <Loading label="Loading order">
          <ProfileSkeleton />
        </Loading>
      ) : (
        <OrderBody order={q.data} />
      )}
    </Page>
  )
}

type Selection = { kind: 'order' } | { kind: 'trip'; id: string } | { kind: 'new'; spot: NewTripSpot } | { kind: 'pick' }

function OrderBody({ order: o }: { order: OrderDetail }) {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const f = useGlobalFilters()
  const [view, setViewState] = useState<View>(readView)
  const setView = (v: View) => {
    setViewState(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      /* per-viewer convenience only */
    }
  }

  const spotAfter = (afterId: string | null): NewTripSpot => {
    const i = afterId ? o.trips.findIndex((t) => t.dispatch.id === afterId) : o.trips.length - 1
    const prev = o.trips[i]
    const next = afterId ? o.trips[i + 1] : undefined
    const fromId = prev?.dispatch.destination.id ?? o.origin.id
    const toId = next && next.dispatch.origin.id !== fromId ? next.dispatch.origin.id : o.destination.id
    return { afterDispatchId: afterId, fromId, toId, pickupOn: prev?.dispatch.deliveryOn ?? prev?.dispatch.pickupOn ?? o.pickupOn }
  }
  const [sel, setSel] = useState<Selection>(() => (s.add === 'end' && !o.trips.length ? { kind: 'new', spot: spotAfter(null) } : s.trip ? { kind: 'trip', id: s.trip } : { kind: 'order' }))
  useEffect(() => {
    if (s.add || s.trip) void navigate({ search: {}, replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const selectedTrip = sel.kind === 'trip' ? o.trips.find((t) => t.dispatch.id === sel.id) ?? null : null
  const addAfter = (id: string | null) => {
    const t = id ? o.trips.find((x) => x.dispatch.id === id) : null
    // A trip that already ran (approved sheet) keeps its route; the new one simply follows it.
    setSel({ kind: 'new', spot: spotAfter(t ? t.dispatch.id : null) })
  }
  const removal = useRemoveTrip(o, () => setSel({ kind: 'order' }))
  const removeTrip = removal.ask

  const m = o.money
  const pct = m.revenueCadMinor ? ((m.marginCadMinor ?? 0) / m.revenueCadMinor) * 100 : null
  const miles = o.trips.reduce((x, t) => x + (plannedMiles(t.dispatch.plannedKm) ?? 0), 0)

  return (
    <>
      <PageHeader
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="num">{o.number ? `Order ${o.number}` : 'Order (no TMS number yet)'}</span>
            <OrderStatusBadge status={o.status} />
          </span>
        }
        meta={
          <span className="inline-flex flex-wrap items-center gap-1.5 text-[13px] text-fg-2">
            {o.origin.city}, {o.origin.region} <ArrowRight className="size-3.5 text-fg-3" aria-hidden />
            {o.stops.map((st) => (
              <span key={st.id} className="inline-flex items-center gap-1.5">
                {st.location.city} <ArrowRight className="size-3.5 text-fg-3" aria-hidden />
              </span>
            ))}
            {o.destination.city}, {o.destination.region}
            {o.port && <span className="text-fg-3">· via {o.port.name}</span>}
            <span className="text-fg-3">
              · pickup {o.pickupOn}
              {o.deliveryOn ? ` · deliver by ${o.deliveryOn}` : ''}
            </span>
          </span>
        }
        actions={
          <>
            <SegmentedControl label="View" value={view} onValueChange={(v) => setView(v as View)} options={[{ value: 'list', label: 'List' }, { value: 'flow', label: 'Flow' }]} />
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/orders/$orderId/edit', params: { orderId: o.id } })}>
              <Pencil className="size-4" /> Edit order
            </Button>
          </>
        }
      />

      {!o.number && (
        <p className="rounded-control bg-review-bg px-3 py-2 text-[13px] text-review">
          This order was made from a trip typed before orders existed.{' '}
          <Link to="/orders/$orderId/edit" params={{ orderId: o.id }} className="font-medium underline">
            Type its TMS number in
          </Link>
          .
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Order price" value={formatMinor(m.priceCadMinor)} hint={`${o.customers.length} ${o.customers.length === 1 ? 'customer' : 'customers'}${m.extraMoneyCadMinor ? ` · +${formatMinor(m.extraMoneyCadMinor)} extra` : ''}`} />
        <Stat label="Costs" value={formatMinor(m.costCadMinor)} hint={`${o.tripCount} ${o.tripCount === 1 ? 'trip' : 'trips'} · ${o.sheetsIn} trip ${o.sheetsIn === 1 ? 'sheet' : 'sheets'} in`} />
        <Stat label={m.final ? 'Margin' : 'Margin so far'} value={formatMinor(m.marginCadMinor)} hint={pct == null ? '' : `${pct.toFixed(1)}% of revenue`} tone={(m.marginCadMinor ?? 0) < 0 ? 'bad' : 'good'} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-4">
          <Panel title="Order" action={<Button size="sm" variant="ghost" onClick={() => setSel({ kind: 'order' })}>Details</Button>}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-4">
              <Fact k="Order">{o.number ?? '—'}</Fact>
              <Fact k={o.customers.length === 1 ? 'Customer' : 'Customers'}>{o.customers.map((c) => c.customer.name).join(', ')}</Fact>
              <Fact k="Price">{formatMinor(m.priceCadMinor)}</Fact>
              <Fact k={o.stops.length ? `Route · ${o.stops.length + 2} stops` : 'Route'}>
                {o.origin.city} → {o.destination.city}
              </Fact>
            </dl>
            {o.stops.length > 0 && <StopStrip origin={o.origin} stops={o.stops} destination={o.destination} pickupOn={o.pickupOn} deliveryOn={o.deliveryOn} />}
          </Panel>

          {view === 'list' ? (
            <Panel title="Trips" bodyClassName="p-0">
              <OrderTrips order={o} selected={selectedTrip?.dispatch.id ?? null} onSelect={(id) => setSel({ kind: 'trip', id })} onAddAfter={addAfter} onRemove={removeTrip} />
              <div className="flex flex-wrap items-center gap-3 border-t border-line-subtle px-4 py-2.5">
                <Button size="sm" onClick={() => addAfter(null)}>
                  <Plus className="size-4" /> Add a trip
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setSel({ kind: 'pick' })} aria-pressed={sel.kind === 'pick'}>
                  <Truck className="size-4" /> Use a trip from another order
                </Button>
                <span className="text-[12px] text-fg-3">Click a trip to change it.</span>
              </div>
            </Panel>
          ) : (
            <OrderFlow order={o} selected={selectedTrip?.dispatch.id ?? null} onSelect={(id) => setSel({ kind: 'trip', id })} onSelectOrder={() => setSel({ kind: 'order' })} onAddAfter={addAfter} onAddEnd={() => addAfter(null)} onRemove={removeTrip} />
          )}

          <Panel title="Who paid what" description="The order’s costs shared by each customer’s share of the price ." bodyClassName="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-line bg-muted text-left text-[12px] text-fg-2">
                    <th className="px-3 py-2 font-medium">Customer</th>
                    <th className="px-3 py-2 text-right font-medium">Paid</th>
                    {view === 'flow' && <th className="px-3 py-2 text-right font-medium">Share of costs</th>}
                    <th className="px-3 py-2 text-right font-medium">Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {o.split.map((c) => (
                    <tr key={c.customerLineId} className="border-b border-line-subtle">
                      <td className="px-3 py-2">{c.customer.name}</td>
                      <td className="px-3 py-2 text-right">
                        <Money money={c.rate} mode={f.cur} />
                      </td>
                      {view === 'flow' && <td className="num px-3 py-2 text-right">{formatMinor(c.costShareCadMinor)}</td>}
                      <td className="num px-3 py-2 text-right">{formatMinor(c.marginCadMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="Edit history" description="Order number, customers and prices, places, trips added or removed, extra charges." bodyClassName="p-0">
            {o.edits.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-fg-3">No changes yet.</p>
            ) : (
              <ol className="divide-y divide-line-subtle">
                {o.edits.slice(0, 30).map((e) => (
                  <li key={e.id} className="grid gap-0.5 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-baseline sm:gap-3">
                    <span className="text-[12px] font-medium text-fg-2 first-letter:uppercase">{e.field}</span>
                    <span className="min-w-0 truncate text-[13px]">
                      {e.oldValue && <span className="text-fg-3 line-through decoration-fg-3/50">{e.oldValue}</span>}
                      {e.oldValue && e.newValue && <ArrowRight className="mx-1.5 inline size-3 text-fg-3" aria-hidden />}
                      {e.newValue && <span className="font-medium text-fg">{e.newValue}</span>}
                    </span>
                    <span className="text-[11.5px] text-fg-3" title={e.editedBy}>
                      {e.editedBy.split('@')[0]} · {e.editedAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        <aside className="min-w-0 xl:sticky xl:top-4 xl:self-start" aria-label="Edit">
          {sel.kind === 'trip' && selectedTrip ? (
            <OrderTripPanel order={o} trip={selectedTrip} spot={null} onDone={(id) => setSel(id ? { kind: 'trip', id } : { kind: 'order' })} />
          ) : sel.kind === 'pick' ? (
            <TripPicker order={o} onClose={() => setSel({ kind: 'order' })} onLinked={(id) => setSel({ kind: 'trip', id })} />
          ) : sel.kind === 'new' ? (
            <OrderTripPanel order={o} trip={null} spot={sel.spot} onDone={(id) => setSel(id ? { kind: 'trip', id } : { kind: 'order' })} />
          ) : (
            <Panel title={o.number ? `Order ${o.number}` : 'Order'} action={<Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/orders/$orderId/edit', params: { orderId: o.id } })}>Edit</Button>}>
              <ul className="grid gap-1.5 text-[13px]">
                {o.customers.map((c) => (
                  <li key={c.id} className="flex justify-between gap-3">
                    <span>{c.customer.name}</span>
                    <Money money={c.rate} mode={f.cur} />
                  </li>
                ))}
              </ul>
              <p className="num mt-3 border-t border-line-subtle pt-2 text-[12.5px] text-fg-2">
                {formatInt(miles)} planned mi over {o.tripCount} {o.tripCount === 1 ? 'trip' : 'trips'}
                {miles ? ` · ${formatMinor(Math.round((m.revenueCadMinor ?? 0) / miles))}/mi` : ''}
              </p>
              <p className="mt-2 text-[12px] text-fg-3">Click a trip to change its truck, driver, pay or share of the price. Fuel is estimated until its trip sheet is in, then the Petro-Pass purchases replace it.</p>
            </Panel>
          )}
        </aside>
      </div>
      {removal.dialog}
    </>
  )
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-panel border border-line bg-surface px-4 py-3">
      <p className="text-[12px] text-fg-2">{label}</p>
      <p className={cn('num text-[20px] font-semibold', tone === 'good' && 'text-approved', tone === 'bad' && 'text-error')}>{value}</p>
      <p className="text-[11.5px] text-fg-3">{hint}</p>
    </div>
  )
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-fg-3">{k}</dt>
      <dd className="num truncate font-medium">{children}</dd>
    </div>
  )
}
