import { Users } from 'lucide-react'
import { formatInt, formatMinor } from '@shared/format'
import type { Trip } from '@shared/types'
import { cn } from '~/lib/utils'

/**
 * Driver pay for a trip envelope, filled in from dispatch: each load's pay as set on its dispatch, plus the empty miles at
 * the driver's per-mile rate from the driver list. Says what's missing (a dispatch with no pay, a driver with no rate) and
 * shows the equal split on team trips.
 */
export function TripDriverPay({ trip, className }: { trip: Trip; className?: string }) {
  const p = trip.driverPay
  if (!trip.loads.length)
    return <p className={cn('text-[12px] text-fg-3', className)}>Driver pay comes from the linked loads. Link them to work it out.</p>
  return (
    <div className={cn('space-y-1 text-[12.5px]', className)}>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-fg">Driver pay {p.totalCadMinor != null ? formatMinor(p.totalCadMinor) : '—'}</span>
        <span className="text-fg-3">
          loads {formatMinor(p.loadsCadMinor)} from dispatch
          {p.emptyMiles > 0 &&
            (p.emptyCadMinor != null
              ? ` + empty ${formatInt(p.emptyMiles)} mi × ${formatMinor(p.emptyRateMinor)} = ${formatMinor(p.emptyCadMinor)}`
              : ` + empty ${formatInt(p.emptyMiles)} mi (no rate on the driver list)`)}
        </span>
      </p>
      {p.loadsWithoutPay.length > 0 && (
        <p className="text-[12px] text-review">
          {p.loadsWithoutPay.length === 1 ? `Trip ${p.loadsWithoutPay[0]} has` : `Trips ${p.loadsWithoutPay.join(', ')} have`} no driver pay on the dispatch yet. Set it on the dispatch and it fills in here.
        </p>
      )}
      {p.teamTrip && (
        <p className="flex items-center gap-1 text-[12px] text-review">
          <Users className="size-3.5" aria-hidden /> Two drivers on this run: the pay splits equally
          {p.perDriverCadMinor != null && `, ${formatMinor(p.perDriverCadMinor)} each`}.
        </p>
      )}
    </div>
  )
}
