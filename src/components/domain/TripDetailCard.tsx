import { ArrowRight, CircleGauge, Container, Fuel, Link2, User } from 'lucide-react'
import type { ReactNode } from 'react'
import { formatInt, formatMinor, formatPerMile } from '@shared/format'
import type { Trip, TripLegView, TripLoad } from '@shared/types'
import { cn } from '~/lib/utils'

/**
 * The per-trip breakdown under a trip sheet row (decided 2026-10-16: detail cards, not sub-rows). One card per trip
 * number with its customer, route, miles, earnings, $/mi, costs and margin; a dashed card for the empty miles; the run's
 * facts above and its totals below. The legs are already split in code (shared/tripLink.ts); this only shows them.
 */
export function TripDetailCard({ trip, onOpen }: { trip: Trip; onOpen: () => void }) {
  // With no load linked the run can't be split by trip: its miles aren't "empty", they're just not split yet.
  const linked = trip.loads.length > 0
  const loaded = trip.legs.filter((l) => l.kind === 'loaded')
  const empty = linked ? trip.legs.find((l) => l.kind === 'empty') : undefined
  const loadFor = (l: TripLegView) => trip.loads.find((x) => x.dispatchId === l.dispatchId) ?? null
  const margin = linked && trip.legs.length ? trip.legs.reduce((a, l) => a + l.marginCadMinor, 0) : null
  const fuel = trip.legs.length ? trip.legs.reduce((a, l) => a + l.fuelCadMinor + l.reeferCadMinor, 0) : trip.totals.fuelCadMinor
  // Trip numbers on the envelope with no dispatch linked: shown so the run is complete, with a nudge to link them.
  const unlinked = trip.tripNumbers.filter((n) => !trip.loads.some((l) => l.number === n))

  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-fg-2">
        <Fact icon={<User className="size-3.5" />}>{trip.drivers.map((d) => d.name).join(' + ') || 'No driver'}</Fact>
        <Fact icon={<Container className="size-3.5" />}>{trip.trailers.length ? `Trailer ${trip.trailers.map((t) => t.unitNumber).join(', ')}` : 'No trailer'}</Fact>
        <Fact icon={<CircleGauge className="size-3.5" />}>
          <span className="num">{trip.odometerStartKm != null ? formatInt(trip.odometerStartKm) : '—'}</span>
          <ArrowRight className="size-3" />
          <span className="num">{trip.odometerEndKm != null ? formatInt(trip.odometerEndKm) : '—'}</span> km
        </Fact>
        <Fact icon={<Fuel className="size-3.5" />}>{trip.totals.kmPerL != null ? `${trip.totals.kmPerL.toFixed(2)} km/L` : 'km/L —'}</Fact>
        {trip.legsNote && <span className="text-[12px] text-review">{trip.legsNote}</span>}
      </div>

      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(15.5rem, 1fr))' }}>
        {loaded.map((l) => (
          <LegCard key={l.dispatchId ?? l.number} leg={l} load={loadFor(l)} />
        ))}
        {unlinked.map((n) => (
          <div key={n} className="rounded-lg border border-line bg-surface p-3">
            <div className="flex items-baseline justify-between">
              <span className="num text-[13px] font-semibold">Trip {n}</span>
              <span className="text-[11px] text-review">not linked</span>
            </div>
            <p className="mt-2 text-[12.5px] text-fg-2">Link this trip's load to see its customer, earnings and margin.</p>
            <button type="button" onClick={onOpen} className="mt-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-subtle">
              <Link2 className="size-3.5" /> Link a load
            </button>
          </div>
        ))}
        {empty && empty.miles > 0 && <LegCard leg={empty} load={null} />}
        {!linked && (
          <div className="rounded-lg border border-dashed border-line-strong bg-surface p-3">
            <div className="flex items-baseline justify-between">
              <span className="text-[13px] font-semibold">Not split yet</span>
              <span className="num text-[11px] text-fg-3">{trip.miles != null ? `${formatInt(Math.round(trip.miles))} mi` : ''}</span>
            </div>
            <p className="mt-2 text-[12.5px] text-fg-2">
              {trip.tripNumbers.length ? 'No load is linked to this run yet, so its miles and costs can’t be split by trip.' : 'No trip numbers were read from this envelope.'}
            </p>
            <button type="button" onClick={onOpen} className="mt-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-subtle">
              <Link2 className="size-3.5" /> Link loads
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line-subtle pt-2 text-[12.5px] text-fg-2">
        <span>
          Run earnings <span className="num text-fg">{formatMinor(trip.earningsCadMinor)}</span>
        </span>
        <span>
          Fuel <span className="num text-fg">{formatMinor(fuel)}</span>
        </span>
        {(trip.totals.tollsCadMinor > 0 || trip.totals.otherCadMinor > 0) && (
          <span>
            Tolls and other <span className="num text-fg">{formatMinor(trip.totals.tollsCadMinor + trip.totals.otherCadMinor)}</span>
          </span>
        )}
        {linked && trip.driverPay.totalCadMinor != null && (
          <span>
            Driver pay <span className="num text-fg">{formatMinor(trip.driverPay.totalCadMinor)}</span>
            {trip.driverPay.teamTrip && trip.driverPay.perDriverCadMinor != null && <span className="text-fg-3"> · {formatMinor(trip.driverPay.perDriverCadMinor)} each</span>}
          </span>
        )}
        {margin != null && (
          <span>
            Margin <span className={cn('num', margin >= 0 ? 'text-approved' : 'text-error')}>{formatMinor(margin)}</span>
          </span>
        )}
        <button type="button" onClick={onOpen} className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-accent hover:bg-accent-subtle">
          Open trip sheet <ArrowRight className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-fg-3" aria-hidden>
        {icon}
      </span>
      {children}
    </span>
  )
}

const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function LegCard({ leg, load }: { leg: TripLegView; load: TripLoad | null }) {
  const isEmpty = leg.kind === 'empty'
  const perMile = !isEmpty && leg.revenueCadMinor != null && leg.miles > 0 ? leg.revenueCadMinor / leg.miles : null
  const costs = leg.fuelCadMinor + leg.reeferCadMinor + leg.tollsCadMinor + leg.otherCadMinor + (leg.driverPayCadMinor ?? 0)
  const otherEmpty = leg.miles - leg.runs.reduce((s, r) => s + r.miles, 0)
  const when = load ? [load.pickupOn, load.deliveryOn].filter((d): d is string => !!d) : []
  return (
    <div className={cn('rounded-lg border bg-surface p-3', isEmpty ? 'border-dashed border-line-strong' : 'border-line')}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="num text-[13px] font-semibold">{isEmpty ? 'Empty miles' : `Trip ${leg.number ?? '—'}`}</span>
        <span className="text-[11px] text-fg-3">{isEmpty ? 'no load' : when.length ? [...new Set(when)].map(dayLabel).join(' → ') : ''}</span>
      </div>
      <p className="mt-0.5 truncate text-[12.5px] text-fg">{isEmpty ? 'Driving without a load' : (leg.customer ?? '—')}</p>
      <p className="mb-2 flex min-w-0 items-center gap-1 text-[12px] text-fg-2">
        {isEmpty ? (
          <span>&nbsp;</span>
        ) : (
          <>
            <span className="truncate">{leg.from ?? '—'}</span>
            <ArrowRight className="size-3 shrink-0" />
            <span className="truncate">{leg.to ?? '—'}</span>
          </>
        )}
      </p>
      {leg.runs.length > 0 && (
        <ul className="mb-2 grid gap-0.5 border-y border-line-subtle py-1.5 text-[12px]" aria-label="Where the empty miles were driven">
          {leg.runs.map((r) => (
            <Line key={r.dispatchId} label={`${r.from} → ${r.to}`} value={`${formatInt(r.miles)} mi`} />
          ))}
          {otherEmpty > 0 && <Line label="Other empty miles" value={`${formatInt(otherEmpty)} mi`} />}
        </ul>
      )}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        <Stat label="Miles">{formatInt(Math.round(leg.miles))}</Stat>
        <Stat label="Earning">{isEmpty ? '—' : formatMinor(leg.revenueCadMinor)}</Stat>
        <Stat label="Per mile">{perMile == null ? '—' : formatPerMile(perMile).replace('/mi', '')}</Stat>
        <Stat label="Fuel">{formatMinor(leg.fuelCadMinor + leg.reeferCadMinor)}</Stat>
        <Stat label="Driver pay">{leg.driverPayCadMinor == null ? <span className="text-fg-3">not set</span> : formatMinor(leg.driverPayCadMinor)}</Stat>
        {(leg.tollsCadMinor > 0 || leg.otherCadMinor > 0) && <Stat label="Tolls and other">{formatMinor(leg.tollsCadMinor + leg.otherCadMinor)}</Stat>}
        {!isEmpty && leg.deadMilesCadMinor > 0 && <Stat label="Dead miles to pickup">{formatMinor(leg.deadMilesCadMinor)}</Stat>}
      </dl>
      {leg.runs.length > 0 && (
        <ul className="mt-2 grid gap-0.5 border-t border-line-subtle pt-1.5 text-[12px]">
          <Line label="Total cost" value={formatMinor(costs)} />
          {leg.runs.map((r) => (
            <Line key={r.dispatchId} label={`Charged to trip ${r.number}`} value={formatMinor(r.costCadMinor)} />
          ))}
        </ul>
      )}
      <div className="mt-2 flex items-center justify-between border-t border-line-subtle pt-1.5 text-[12px]">
        <span className="text-fg-3">{isEmpty ? (leg.runs.length ? 'Cost left here' : 'Cost') : 'Margin'}</span>
        <span className={cn('num', isEmpty ? 'text-error' : leg.marginCadMinor >= 0 ? 'text-approved' : 'text-error')}>{formatMinor(leg.marginCadMinor)}</span>
      </div>
    </div>
  )
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <li className="flex justify-between gap-3">
      <span className="min-w-0 break-words text-fg-2">{label}</span>
      <span className="num shrink-0">{value}</span>
    </li>
  )
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-fg-3">{label}</dt>
      <dd className="num truncate text-[13px] font-medium text-fg">{children}</dd>
    </div>
  )
}
