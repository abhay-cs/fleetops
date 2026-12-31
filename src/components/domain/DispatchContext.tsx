// The live context beside a dispatch: route map, planned distance, past rates on the lane, recent work orders on the
// unit. Shared by the add/edit form (updates as fields fill in), the record page and the lane drawer.
import { Link } from '@tanstack/react-router'
import { MapPin } from 'lucide-react'
import { lazy, Suspense, useMemo } from 'react'
import { cityName, placeName } from '@shared/dispatch'
import { formatInt, formatKm, formatMinor, formatMiles, formatPerMile } from '@shared/format'
import { perMile, plannedMiles } from '@shared/tripLink'
import { kmToMiles } from '@shared/units'
import type { LaneSummary, Location, PortOfEntry, RoutePlan, UnitRef, WorkOrder } from '@shared/types'
import { Alert } from '@/registry/components/alert/alert'
import { Sparkline } from '@/registry/components/sparkline/sparkline'
import { Money } from '~/components/ops/Money'
import { Panel } from '~/components/ops/Page'
import { cn } from '~/lib/utils'
import { loadRouteMap } from './UnitTelematics'
import type { PlannedRoute } from './RouteMap'

const RouteMap = lazy(loadRouteMap)

export function toPlannedRoute(plan: RoutePlan | null | undefined, origin: Location | null, destination: Location | null, port: PortOfEntry | null, stops: readonly Location[] = []): PlannedRoute | null {
  if (!origin || !destination) return null
  if (stops.length) {
    // Numbered pins through every stop: 1 = pickup, last = delivery.
    const all = [origin, ...stops, destination]
    return {
      line: plan?.line ?? [],
      points: [
        ...all.map((p, i) => ({ kind: (i === 0 ? 'start' : i === all.length - 1 ? 'end' : 'stop') as 'start' | 'end' | 'stop', lon: p.lon, lat: p.lat, label: `${i + 1} · ${placeName(p)}`, n: i + 1 })),
        ...(port ? [{ kind: 'port' as const, lon: port.lon, lat: port.lat, label: `Port of entry · ${port.name}` }] : []),
      ],
    }
  }
  return {
    line: plan?.line ?? [],
    points: [
      { kind: 'start', lon: origin.lon, lat: origin.lat, label: `Origin · ${placeName(origin)}` },
      ...(port ? [{ kind: 'port' as const, lon: port.lon, lat: port.lat, label: `Port of entry · ${port.name}` }] : []),
      { kind: 'end', lon: destination.lon, lat: destination.lat, label: `Destination · ${placeName(destination)}` },
    ],
  }
}

export function PlanMap({ planned, loading, className }: { planned: PlannedRoute | null; loading?: boolean; className?: string }) {
  return (
    <div className={`relative overflow-hidden rounded-panel border border-line bg-muted ${className ?? 'h-64'}`}>
      <Suspense fallback={<div className="h-full animate-pulse" />}>
        <RouteMap plan={planned} className="h-full w-full" />
      </Suspense>
      {!planned && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-surface/90 px-2.5 py-1 text-[11.5px] text-fg-2 shadow-sm backdrop-blur">
            <MapPin className="size-3.5" aria-hidden /> Pick an origin and destination to see the route
          </span>
        </div>
      )}
      {loading && planned && (
        <div className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-surface/90 px-2.5 py-1 text-[11.5px] text-fg-2 shadow-sm backdrop-blur">
          <span className="size-3 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden />
          Routing…
        </div>
      )}
    </div>
  )
}

/** km and miles together, always. */
export function Distance({ km, className }: { km: number | null | undefined; className?: string }) {
  if (km == null) return <span className="text-fg-3">—</span>
  return (
    <span className={className}>
      <span className="num">{formatKm(km)}</span>
      <span className="text-fg-3"> · </span>
      <span className="num text-fg-2">{formatMiles(kmToMiles(km))}</span>
    </span>
  )
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">{label}</div>
      <div className="mt-0.5 truncate text-[13.5px] font-medium text-fg">{children}</div>
    </div>
  )
}

export function DistancePanel({ plan, loading, savedKm, legNames }: { plan: RoutePlan | null | undefined; loading?: boolean; savedKm?: number | null; legNames?: string[] }) {
  // On a saved dispatch: say so when it was priced on a different distance (the straight-line estimate) than the
  // truck route now available. Saving the dispatch again moves it onto the truck route.
  const repriceNote =
    plan && savedKm != null && plan.provider.startsWith('OpenRouteService') && Math.abs(savedKm - plan.km) >= 2 ? (
      <p className="mt-2 rounded-control bg-review-bg px-2.5 py-1.5 text-[12px] text-review">
        This dispatch was priced on {formatKm(savedKm)} · {formatMiles(kmToMiles(savedKm))}, the straight-line estimate. Saving it again (Edit → Save changes) updates the distance, and a per-mile price, to the truck route.
      </p>
    ) : null
  return (
    <Panel title="Planned distance" action={plan && <span className="text-[11px] text-fg-3">{plan.cached ? 'From route cache' : 'Just routed'}</span>}>
      {plan ? (
        <div className="space-y-1">
          <Distance km={plan.km} className="text-lg font-semibold tracking-tight" />
          {plan.legs && plan.legs.length > 1 && (
            // Through stops: each leg, then the total above.
            <ol className="my-1.5 grid gap-0.5 text-[12px]">
              {plan.legs.map((l, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate text-fg-2">
                    {i + 1}. {legNames?.[i] ?? `Leg ${i + 1}`}
                  </span>
                  <span className="num shrink-0">{formatMiles(kmToMiles(l.km))}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="text-[11.5px] text-fg-3">
            {plan.minutes != null && <>About {formatInt(Math.round(plan.minutes / 60))} h driving · </>}
            {plan.provider}
          </p>
          {plan.provider.startsWith('OpenRouteService') && (
            // Attribution the routing service asks for whenever its routes are shown.
            <p className="text-[10.5px] text-fg-3">
              Route ©{' '}
              <a href="https://openrouteservice.org" target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                openrouteservice.org
              </a>{' '}
              by HeiGIT · Map data © OpenStreetMap contributors
            </p>
          )}
          {plan.provider.startsWith('Estimate') && <p className="text-[11.5px] text-review">Straight-line estimate, not the road distance. Per-mile totals use it until a truck route is available.</p>}
          {repriceNote}
        </div>
      ) : (
        <p className="text-[13px] text-fg-3">{loading ? 'Routing…' : 'Appears once origin and destination are set.'}</p>
      )}
    </Panel>
  )
}

export function LaneRatesPanel({ lane, km, customerName, loading }: { lane: LaneSummary | null | undefined; km: number | null | undefined; customerName?: string; loading?: boolean }) {
  const s = lane?.stats
  // Per planned mile: this dispatch's distance when known (the form), else the lane's last planned distance.
  const planned = s?.avgCadMinor != null && km ? perMile(s.avgCadMinor, plannedMiles(km)) : s?.perMileCadMinor ?? null
  const ran = s?.actualPerMileCadMinor != null
  const history = useMemo(() => lane?.history.slice(-24) ?? [], [lane])
  return (
    <Panel title="Past rates on this lane" description={customerName ? `${customerName} · all dates · compared in CAD` : 'All customers · compared in CAD'}>
      {!lane || !s || s.trips === 0 ? (
        <p className="text-[13px] text-fg-3">{loading ? 'Looking up past trips…' : 'No earlier trips on this lane. This will be the first.'}</p>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Last">{s.last ? <Money money={s.last} mode="orig" /> : '—'}</Stat>
            <Stat label="Average">{formatMinor(s.avgCadMinor)}</Stat>
            <Stat label="Trips">{formatInt(s.trips)}</Stat>
            <Stat label="Lowest">{formatMinor(s.minCadMinor)}</Stat>
            <Stat label="Highest">{formatMinor(s.maxCadMinor)}</Stat>
            <Stat label="Avg per mile">{formatPerMile(planned)}</Stat>
          </div>
          {ran && (
            // From trips whose envelope is linked: what the lane actually paid and cost per mile driven.
            <div className="grid grid-cols-3 gap-3 rounded-control bg-muted px-2.5 py-2">
              <Stat label="Actual $/mi">{formatPerMile(s.actualPerMileCadMinor)}</Stat>
              <Stat label="Fuel $/mi">{formatPerMile(s.fuelPerMileCadMinor)}</Stat>
              <Stat label="Margin $/mi">
                <span className={cn(s.marginPerMileCadMinor != null && s.marginPerMileCadMinor < 0 && 'text-error')}>{formatPerMile(s.marginPerMileCadMinor)}</span>
              </Stat>
            </div>
          )}
          {history.length > 1 && (
            <Sparkline
              label="Rate history (CAD)"
              data={history.map((h) => h.cadMinor / 100)}
              labels={history.map((h) => h.date)}
              formatValue={(v) => formatMinor(Math.round(v * 100))}
              value={formatMinor(history[history.length - 1]!.cadMinor)}
              change={`last run ${s.lastRunOn}`}
              width={320}
              height={56}
            />
          )}
        </div>
      )}
    </Panel>
  )
}

export function WorkOrderWarning({ unit, workOrders }: { unit: UnitRef | null; workOrders: WorkOrder[] | undefined }) {
  if (!unit || !workOrders?.length) return null
  const wo = workOrders[0]!
  return (
    <Alert tone="warning" title={`Recent work order on ${unit.unitNumber}`}>
      <span className="block text-[13px]">
        {wo.openedOn ?? 'Undated'} · {wo.repairsText ? wo.repairsText.slice(0, 80) : 'No description'}
        {wo.reviewStatus !== 'approved' && ' · not yet reviewed'}.{' '}
        <Link to="/work-orders" search={{ open: wo.id, focus: wo.id } as never} className="font-medium text-accent underline-offset-2 hover:underline">
          Open work order
        </Link>
        {workOrders.length > 1 && <span className="text-fg-3"> (+{workOrders.length - 1} more)</span>}
      </span>
    </Alert>
  )
}

export const laneLabel = (l: Pick<LaneSummary, 'origin' | 'destination'>) => `${cityName(l.origin)} → ${cityName(l.destination)}`
