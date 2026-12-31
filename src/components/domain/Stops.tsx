// Stops on an order or a trip: the numbered list (trip panel, "Use a trip" confirm step) and the strip on the order page.
import { Link } from '@tanstack/react-router'
import type { Location, OrderStop, RouteStop } from '@shared/types'
import { cn } from '~/lib/utils'

const shortDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })

/** A numbered dot: green for a pick-up, dark for a drop, grey for a place passed through. */
export function StopDot({ n, kind }: { n: number; kind: 'pick' | 'drop' | null }) {
  return (
    <span
      aria-hidden
      className={cn(
        'num grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold',
        kind === 'pick' ? 'bg-approved text-white' : kind === 'drop' ? 'bg-fg text-surface' : 'bg-muted text-fg-2 ring-1 ring-line',
      )}
    >
      {n}
    </span>
  )
}

/** "Saint-Hubert → Laval → Winnipeg". */
export const routeText = (places: readonly Pick<Location, 'city'>[]) => places.map((p) => p.city).join(' → ')

/** A trip's stops in driving order, each with what happens there (pick up / drop, for which order). */
export function StopList({ stops, orderId, className }: { stops: readonly RouteStop[]; orderId?: string; className?: string }) {
  return (
    <ol className={cn('grid gap-1.5', className)}>
      {stops.map((s, i) => {
        const kind = s.events.some((e) => e.kind === 'drop') ? 'drop' : s.events.length ? 'pick' : null
        return (
          <li key={`${s.location.id}-${i}`} className="flex items-start gap-2 text-[13px]">
            <StopDot n={i + 1} kind={kind} />
            <span className="min-w-0">
              <span className="block font-medium">
                {s.location.city}, {s.location.region}
              </span>
              <span className="block text-[11.5px] text-fg-3">
                {s.events.length
                  ? s.events.map((e, k) => (
                      <span key={k}>
                        {k > 0 && ' · '}
                        {e.kind === 'pick' ? 'pick up' : 'drop'}{' '}
                        {orderId && e.orderId !== orderId ? (
                          <Link to="/orders/$orderId" params={{ orderId: e.orderId }} className="text-accent hover:underline">
                            {e.orderNumber ?? 'other order'}
                          </Link>
                        ) : (
                          (e.orderNumber ?? 'this order')
                        )}
                      </span>
                    ))
                  : 'passing through'}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** The order's stops as one line of numbered chips: pickup, the stops in between, delivery. */
export function StopStrip({ origin, stops, destination, pickupOn, deliveryOn }: { origin: Location; stops: readonly OrderStop[]; destination: Location; pickupOn: string; deliveryOn: string | null }) {
  const all = [{ kind: 'pick' as const, location: origin, stopOn: pickupOn }, ...stops, { kind: 'drop' as const, location: destination, stopOn: deliveryOn }]
  return (
    <ol className="mt-3 flex flex-wrap gap-1.5 border-t border-line-subtle pt-3" aria-label="Stops">
      {all.map((s, i) => (
        <li key={i} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-0.5 pr-2.5 pl-0.5 text-[12px]">
          <StopDot n={i + 1} kind={s.kind} />
          <span>
            {s.location.city} · {s.kind === 'pick' ? 'pick up' : 'drop'}
            {s.stopOn ? <span className="text-fg-3"> · {shortDate(s.stopOn)}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  )
}
