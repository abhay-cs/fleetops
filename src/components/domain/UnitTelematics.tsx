import { AlertTriangle, Fuel, MapPin, Radio, WifiOff } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { formatInt } from '@shared/format'
import type { UnitLive, UnitTelemetry } from '@shared/types'
import { LineChart } from '@/registry/components/line-chart/line-chart'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { ExplainPopover } from '~/components/ops/KpiCard'
import { ChartSkeleton, isFailed, LoadFailed, Loading, StatsSkeleton } from '~/components/ops/Loading'
import { Panel } from '~/components/ops/Page'
import { useQueryClient } from '@tanstack/react-query'
import { DEFAULT_ROUTE_DAYS, prefetchUnitRoute, routeDefaultEndDay, routeNow, routeWindow, useUnitRoute, useUnitTelemetry } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { metrics } from '~/modules/metrics'

/** One import function, so the idle/hover prefetch and lazy() share the same module load. */
export const loadRouteMap = () => import('./RouteMap')
const RouteMap = lazy(loadRouteMap)

const MAP_STYLE_URL = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' }
function prefetchMapStyle() {
  const href = MAP_STYLE_URL[document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light']
  if (document.querySelector(`link[rel="prefetch"][href="${href}"]`)) return
  document.head.append(Object.assign(document.createElement('link'), { rel: 'prefetch', href, crossOrigin: 'anonymous' }))
}

/**
 * Warm the Route tab: map code on idle as soon as a profile opens; on hover/focus/touch of the tab, also the route
 * data (same query key as the tab, so the click reuses the request) and the map style.
 */
export function useWarmRoute(unitId: string, kind: 'truck' | 'trailer', rangeTo: string) {
  const qc = useQueryClient()
  useEffect(() => {
    if (kind !== 'truck') return
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1200))
    const id = idle(() => void loadRouteMap())
    return () => (window.cancelIdleCallback ?? window.clearTimeout)(id as number)
  }, [kind])
  return () => {
    if (kind !== 'truck') return
    void loadRouteMap()
    void prefetchUnitRoute(qc, unitId, rangeTo)
    prefetchMapStyle()
  }
}

const COUNTRY_TONE = { CA: 'bg-series-1', US: 'bg-series-3', MX: 'bg-series-4' }
const COUNTRY_NAME = { CA: 'Canada', US: 'United States', MX: 'Mexico' }

export function ago(iso: string) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  if (min < 2) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'bad' }) {
  return (
    <div className="min-w-0 rounded-panel border border-line bg-surface p-3">
      <p className="text-[11.5px] font-medium text-fg-3">{label}</p>
      <p className={cn('num mt-0.5 truncate text-lg font-semibold', tone === 'good' && 'text-approved', tone === 'bad' && 'text-error')}>{value}</p>
      {hint && <p className="truncate text-[11px] text-fg-3">{hint}</p>}
    </div>
  )
}

export function LiveStrip({ live }: { live: UnitLive }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-panel border border-line bg-surface px-3 py-2 text-[12.5px]">
      <span className={cn('inline-flex items-center gap-1.5 font-medium', live.offline ? 'text-error' : 'text-approved')}>
        {live.offline ? <WifiOff className="size-3.5" /> : <Radio className="size-3.5" />}
        {live.offline ? `Gateway offline · last seen ${ago(live.observedAt)}` : `Live · ${ago(live.observedAt)}`}
      </span>
      {live.place && (
        <span className="inline-flex items-center gap-1 text-fg-2">
          <MapPin className="size-3.5" /> {live.place}
          {live.speedKph ? ` · ${Math.round(live.speedKph)} km/h` : live.engineState ? ` · engine ${live.engineState.toLowerCase()}` : ''}
        </span>
      )}
      {live.fuelPercent != null && (
        <span className="inline-flex items-center gap-1 text-fg-2">
          <Fuel className="size-3.5" /> {Math.round(live.fuelPercent)}%
        </span>
      )}
      {live.faultCodes.length > 0 && (
        <span
          className={cn('inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-medium', live.faultLamp === 'stop' ? 'bg-error-bg text-error' : live.faultLamp === 'warning' ? 'bg-review-bg text-review' : 'bg-muted text-fg-2')}
          title={live.faultCodes.join(', ')}
        >
          <AlertTriangle className="size-3 shrink-0" />
          {live.faultLamp === 'stop' ? 'Stop lamp on · ' : live.faultLamp === 'warning' ? 'Warning lamp on · ' : 'No dash lamp · '}
          {live.faultCodes.length} fault code{live.faultCodes.length > 1 ? 's' : ''}
        </span>
      )}
    </div>
  )
}

export function TelematicsTab({ unitId, kind }: { unitId: string; kind: 'truck' | 'trailer' }) {
  const t = useUnitTelemetry(unitId)
  if (isFailed(t)) return <LoadFailed query={t} what="telematics" className="rounded-panel border border-line bg-surface" />
  if (!t.data)
    return (
      <Loading label="Loading telematics" retrying={t.failureCount > 0 && t.isFetching} className="space-y-4">
        <StatsSkeleton count={4} className="md:grid-cols-4" />
        <div className="rounded-panel border border-line bg-surface p-4"><ChartSkeleton height={220} bars={30} /></div>
      </Loading>
    )
  const d = t.data
  if (!d.linked)
    return (
      <p className="rounded-panel border border-line bg-surface p-6 text-center text-sm text-fg-3">
        {kind === 'trailer' ? 'Trailers have no ELD, so there is no Samsara engine data for them.' : 'This unit is not linked to a Samsara vehicle yet. Link it in Settings → Samsara.'}
      </p>
    )
  return <Telemetry d={d} />
}

function Telemetry({ d }: { d: UnitTelemetry }) {
  const kmpl = d.totals.kmPerLitre
  const chart = d.daily
    .filter((x) => x.distanceKm > 50)
    .map((x) => ({ key: x.day, label: x.day.slice(5), values: { kmpl: x.kmPerLitre ? Math.round(x.kmPerLitre * 100) / 100 : undefined, target: d.targetKmPerLitre } }))
  const jurTotal = d.jurisdictions.reduce((s, j) => s + j.km, 0) || 1
  const countries = (['CA', 'US', 'MX'] as const).map((c) => ({ c, km: d.jurisdictions.filter((j) => j.country === c).reduce((s, j) => s + j.km, 0) })).filter((x) => x.km)

  return (
    <div className="space-y-4">
      {d.live && <LiveStrip live={d.live} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Distance" value={`${formatInt(d.totals.distanceKm)} km`} hint="Samsara, in range" />
        <Stat label="Fuel burned" value={d.totals.fuelLitres != null ? `${formatInt(d.totals.fuelLitres)} L` : '—'} hint="ECU fuel meter" />
        <Stat label="Fuel efficiency" value={kmpl != null ? `${kmpl.toFixed(2)} km/L` : '—'} hint={`Target ${d.targetKmPerLitre.toFixed(1)} km/L`} tone={kmpl == null ? undefined : kmpl >= d.targetKmPerLitre ? 'good' : 'bad'} />
        <Stat label="Idle" value={d.totals.idleShare != null ? `${Math.round(d.totals.idleShare * 100)}%` : '—'} hint={d.totals.idleHours != null ? `${d.totals.idleHours} h of ${d.totals.runHours} h engine on` : undefined} />
        <Stat label="Engine hours" value={d.engineHours != null ? formatInt(d.engineHours) : '—'} hint="Latest reading" />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel className="xl:col-span-2" title="Fuel efficiency by day" description={`km/L on driving days, against the ${d.targetKmPerLitre.toFixed(1)} km/L fleet target`} action={<ExplainPopover def={metrics.fuelEfficiency} />}>
          <LineChart
            label="Fuel efficiency by day"
            data={chart}
            height={220}
            unit="km/L"
            categoryLabel="Day"
            series={[
              { key: 'kmpl', label: 'km/L', area: true },
              { key: 'target', label: 'Target', dashed: true },
            ]}
            formatValue={(v) => `${v.toFixed(2)} km/L`}
            formatTick={(v) => v.toFixed(1)}
            emptyLabel="No driving days in this range"
          />
        </Panel>
        <div className="flex flex-col gap-4">
          <Panel title="Where it drove" description="km by province / state (Samsara IFTA)">
            {d.jurisdictions.length ? (
              <div className="space-y-3">
                <div className="flex h-3 overflow-hidden rounded-full bg-muted" role="img" aria-label={countries.map((c) => `${COUNTRY_NAME[c.c]} ${Math.round((c.km / jurTotal) * 100)}%`).join(', ')}>
                  {countries.map((c) => <div key={c.c} className={COUNTRY_TONE[c.c]} style={{ width: `${(c.km / jurTotal) * 100}%` }} />)}
                </div>
                <div className="flex flex-wrap gap-3 text-[11.5px] text-fg-2">
                  {countries.map((c) => (
                    <span key={c.c} className="inline-flex items-center gap-1"><span className={cn('size-2 rounded-full', COUNTRY_TONE[c.c])} /> {COUNTRY_NAME[c.c]} {Math.round((c.km / jurTotal) * 100)}%</span>
                  ))}
                </div>
                <ul className="space-y-1 text-[12.5px]">
                  {d.jurisdictions.map((j) => (
                    <li key={j.jurisdiction} className="flex justify-between"><span>{j.jurisdiction}</span><span className="num text-fg-2">{formatInt(j.km)} km</span></li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs text-fg-3">No jurisdiction data for this range yet (the IFTA report settles monthly).</p>
            )}
          </Panel>
          <Panel title="Who drove it" description="Samsara driver assignments">
            {d.drivers.length ? (
              <ul className="space-y-1 text-[12.5px]">
                {d.drivers.map((x) => (
                  <li key={x.name} className="flex justify-between"><span>{x.name}</span><span className="text-fg-3 tabular">{x.days} day{x.days > 1 ? 's' : ''}</span></li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-fg-3">No driver logged in to this unit in range.</p>
            )}
          </Panel>
        </div>
      </div>
    </div>
  )
}

const WINDOWS = { '1': 1, '3': 3, '7': 7 } as const

export function RouteTab({ unitId, kind, rangeTo }: { unitId: string; kind: 'truck' | 'trailer'; rangeTo: string }) {
  const [days, setDays] = useState<keyof typeof WINDOWS>(String(DEFAULT_ROUTE_DAYS) as keyof typeof WINDOWS)
  // "Now" is fixed when the tab opens (rounded to 5 min) so the query key (shared with the hover prefetch) stays stable.
  const [now] = useState(routeNow)
  const defaultEnd = useMemo(() => routeDefaultEndDay(now, rangeTo), [rangeTo, now])
  const [endDay, setEndDay] = useState(defaultEnd)
  const { from, to } = routeWindow(now, endDay, WINDOWS[days])
  const route = useUnitRoute(unitId, from, to, kind === 'truck')

  if (kind === 'trailer') return <p className="rounded-panel border border-line bg-surface p-6 text-center text-sm text-fg-3">Trailers have no GPS gateway in Samsara. Open the truck that pulled it instead.</p>

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl label="Route window" value={days} onValueChange={(v) => setDays(v as keyof typeof WINDOWS)} options={[{ value: '1', label: '24 h' }, { value: '3', label: '3 days' }, { value: '7', label: '7 days' }]} />
        <label className="flex items-center gap-2 text-[12.5px] text-fg-2">
          ending
          <input type="date" value={endDay} max={new Date(now).toISOString().slice(0, 10)} onChange={(e) => e.target.value && setEndDay(e.target.value)} className="num h-8 rounded-control border border-line bg-surface px-2 text-[12.5px]" />
        </label>
        <span className="text-xs text-fg-3">Pulled live from Samsara; GPS history is not stored here.</span>
      </div>
      {isFailed(route) ? (
        <LoadFailed query={route} what="route" className="rounded-panel border border-line bg-surface" />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="relative h-[28rem] overflow-hidden rounded-panel border border-line bg-muted">
            {/* The base map loads straight away; the route is drawn into it when the data lands. */}
            <Suspense fallback={<div className="h-full animate-pulse" />}>
              <RouteMap route={route.data} className="h-full w-full" />
            </Suspense>
            {route.isFetching && (
              <div className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-surface/90 px-2.5 py-1 text-[11.5px] text-fg-2 shadow-sm backdrop-blur">
                <span className="size-3 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden />
                Loading route from Samsara…
              </div>
            )}
          </div>
          <Panel title="In this window" bodyClassName="space-y-3 text-[12.5px]">
            {route.data ? (
              <>
                <p>
                  <b className="num text-base">{route.data.distanceKm != null ? `${formatInt(route.data.distanceKm)} km` : '—'}</b> · {route.data.trips.length} trips · {route.data.stops.length} stops ≥ 10 min
                </p>
                <div>
                  <p className="mb-1 text-[11px] font-semibold tracking-wide text-fg-3 uppercase">Trips</p>
                  <ul className="max-h-40 space-y-1 overflow-y-auto">
                    {route.data.trips.map((t) => (
                      <li key={t.start} className="text-fg-2">
                        <span className="num text-fg">{t.start.slice(5, 10)}</span> {t.startPlace ?? '?'} → {t.endPlace ?? '…'} {t.distanceKm != null && <span className="text-fg-3">· {t.distanceKm} km</span>}
                      </li>
                    ))}
                    {!route.data.trips.length && <li className="text-fg-3">No trips.</li>}
                  </ul>
                </div>
                <div>
                  <p className="mb-1 text-[11px] font-semibold tracking-wide text-fg-3 uppercase">Fuel-ups (from the fuel-level sensor)</p>
                  <ul className="space-y-1">
                    {route.data.fuelUps.map((f) => (
                      <li key={f.at} className={cn('flex items-start gap-1.5', f.flag ? 'text-error' : 'text-fg-2')}>
                        {f.flag ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> : <Fuel className="mt-0.5 size-3.5 shrink-0" />}
                        <span>
                          <span className="num">{f.at.slice(5, 16).replace('T', ' ')}</span> · {Math.round(f.fromPercent)}% → {Math.round(f.toPercent)}%{f.litres != null && ` ≈ ${f.litres} L`}
                          {f.flag && <span className="block text-[11px]">A fuel entry near this time was bought somewhere else.</span>}
                        </span>
                      </li>
                    ))}
                    {!route.data.fuelUps.length && <li className="text-fg-3">No fuel-ups detected.</li>}
                  </ul>
                </div>
              </>
            ) : (
              <div className="h-40 animate-pulse rounded bg-muted" />
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
