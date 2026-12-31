// "Use a trip from another order": put this order on a truck that's already going (a shared load). Trips around the
// order's dates, best fit first; a trip whose sheet is approved is shown greyed out. Then a confirm step: truck, driver,
// dates, miles before → after, the stops, and what the trip doesn't reach.
import { ArrowLeft, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { formatInt } from '@shared/format'
import { plannedMiles } from '@shared/tripLink'
import type { OrderDetail, TripCandidate } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { useLinkOrderTrip, useTripCandidates } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { routeText, StopList } from './Stops'

const shortDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })
const dates = (c: TripCandidate) => (c.dispatch.deliveryOn && c.dispatch.deliveryOn !== c.dispatch.pickupOn ? `${shortDate(c.dispatch.pickupOn)} – ${shortDate(c.dispatch.deliveryOn)}` : shortDate(c.dispatch.pickupOn))
const truck = (c: TripCandidate) => `${c.dispatch.unit?.unitNumber ?? 'no truck'} · ${c.dispatch.driver?.name ?? 'no driver'}`
const ordersText = (c: TripCandidate) => c.orders.map((o) => o.number ?? '(no number)').join(', ')

export function TripPicker({ order, onClose, onLinked }: { order: OrderDetail; onClose: () => void; onLinked: (dispatchId: string) => void }) {
  const list = useTripCandidates(order.id, true)
  const link = useLinkOrderTrip()
  const [chosen, setChosen] = useState<string | null>(null)
  const no = order.number ?? 'this order'
  const c = chosen ? list.data?.find((x) => x.dispatch.id === chosen) : null

  if (c) {
    const before = plannedMiles(c.dispatch.plannedKm)
    const after = plannedMiles(c.kmAfter)
    return (
      <Shell title={`Put ${no} on trip ${c.dispatch.number}?`} onBack={() => setChosen(null)} onClose={onClose}>
        <dl className="grid gap-1.5 text-[13px]">
          <Row k="Truck and driver">{truck(c)}</Row>
          <Row k="Dates">{dates(c)}</Row>
          <Row k="Trip miles">
            <span className="num">
              {before != null ? formatInt(before) : '—'} → {after != null ? `about ${formatInt(after)}` : '—'} mi
            </span>
          </Row>
          <Row k="Already carrying">order {ordersText(c)}</Row>
        </dl>
        <StopList stops={c.stopsAfter} className="mt-3 rounded-control border border-line-subtle p-3" />
        <p className={cn('mt-3 rounded-control px-3 py-2 text-[12.5px]', c.good ? 'bg-approved-bg text-approved' : 'bg-info-bg text-info')}>
          {c.good ? 'On the way: ' : ''}
          {c.why}.
        </p>
        {c.leftOff.length > 0 && (
          <p className="mt-2 rounded-control bg-review-bg px-3 py-2 text-[12.5px] text-review">
            This trip ends at {c.dispatch.destination.city}, so it doesn’t reach {routeText(c.leftOff.map((x) => x.location))}. Add a trip from {c.dispatch.destination.city} for the rest afterwards.
          </p>
        )}
        <p className="mt-3 text-[12.5px] text-fg-2">
          The trip’s miles are worked out again through every stop. Its costs are then shared between the orders by their share of the trip, so order {ordersText(c)} shows a smaller cost. You can take {no} off again until the trip sheet is approved.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            size="sm"
            loading={link.isPending}
            onClick={() =>
              link.mutate(
                { orderId: order.id, tripNumber: c.dispatch.number },
                {
                  onSuccess: () => {
                    toast.success(`Order ${no} is on trip ${c.dispatch.number}`)
                    onLinked(c.dispatch.id)
                  },
                  onError: (err) => toast.error('Could not add the order to the trip', { description: err.message }),
                },
              )
            }
          >
            Put {no} on trip {c.dispatch.number}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setChosen(null)}>
            Back
          </Button>
        </div>
      </Shell>
    )
  }

  return (
    <Shell title="Use a trip from another order" onClose={onClose}>
      <p className="text-[13px] text-fg-2">Put {no} on a truck that’s already going. Trips within two weeks of this order, best fit first.</p>
      {list.isLoading ? (
        <p className="mt-3 text-[13px] text-fg-3">Looking for trips…</p>
      ) : list.isError ? (
        <p className="mt-3 text-[13px] text-error">Couldn’t load trips: {list.error.message}</p>
      ) : !list.data?.length ? (
        <p className="mt-3 text-[13px] text-fg-3">No other trips around these dates. Add a trip instead.</p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {list.data.map((x) => (
            <li key={x.dispatch.id}>
              {x.locked ? (
                <div aria-disabled className="rounded-control border border-dashed border-line px-3 py-2 opacity-60">
                  <Head c={x} />
                  <span className="mt-1 inline-block rounded-full bg-muted px-2 py-0.5 text-[11px] text-fg-2">Trip sheet approved · can’t add an order</span>
                </div>
              ) : (
                <button type="button" onClick={() => setChosen(x.dispatch.id)} className="block w-full rounded-control border border-line px-3 py-2 text-left hover:border-accent hover:bg-accent-subtle focus-visible:outline-2 focus-visible:outline-accent">
                  <Head c={x} />
                  <span className="block text-[11.5px] text-fg-3">Carrying order {ordersText(x)}</span>
                  <span className={cn('mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-medium', x.good ? 'bg-approved-bg text-approved' : 'bg-muted text-fg-2')}>
                    {x.why}
                    {x.good && x.kmAfter != null && x.dispatch.plannedKm != null ? (x.kmAfter - x.dispatch.plannedKm < 8 ? ' · no extra miles' : ` · about +${formatInt(plannedMiles(x.kmAfter - x.dispatch.plannedKm))} mi`) : ''}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Shell>
  )
}

function Head({ c }: { c: TripCandidate }) {
  return (
    <>
      <span className="num block text-[13px] font-semibold">
        Trip {c.dispatch.number} · {truck(c)}
      </span>
      <span className="block text-[12px] text-fg-2">
        {routeText(c.stops)} · {dates(c)}
      </span>
    </>
  )
}

function Shell({ title, onBack, onClose, children }: { title: string; onBack?: () => void; onClose: () => void; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col rounded-panel border border-line bg-surface" aria-label={title}>
      <header className="flex items-center gap-2 border-b border-line-subtle px-4 py-3">
        {onBack && (
          <Button type="button" size="sm" variant="ghost" aria-label="Back to the list" onClick={onBack}>
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <h2 className="num text-[15px] font-semibold">{title}</h2>
        <Button type="button" size="sm" variant="ghost" className="ml-auto" aria-label="Close" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </header>
      <div className="p-4">{children}</div>
    </section>
  )
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-fg-3">{k}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  )
}
