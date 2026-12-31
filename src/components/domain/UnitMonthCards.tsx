// Unit page: the top-bar date range month by month. Each card shows the range total, a bar per month (the picked month
// solid) and the picked month against the month before. The month chips pick the month for the whole page (the
// monthly report and the maintenance list follow it).
import { useMemo } from 'react'
import { formatInt, formatKmPerLitre, formatMinor, monthLabel } from '@shared/format'
import type { UnitKind, UnitMonthPoint } from '@shared/types'
import { AnimatedCounter } from '@/registry/components/animated-counter/animated-counter'
import { Badge } from '@/registry/components/badge/badge'
import { LoadFailed, StatsSkeleton, isFailed } from '~/components/ops/Loading'
import { useGlobalFilters } from '~/lib/filters'
import { useFuelTargetValue, useUnitMonthlySeries } from '~/lib/queries'
import { cn } from '~/lib/utils'

const short = (ym: string) => monthLabel(ym).slice(0, 3)
const dollars = (minor: number) => minor / 100
/** Cost per km: Samsara distance where trips have it, else the sheets. */
const kmOf = (p: Pick<UnitMonthPoint, 'samsaraKm' | 'km'>) => p.samsaraKm ?? p.km

interface Card {
  label: string
  /** One value per month, aligned with the points. */
  monthly: (number | null)[]
  total: number | null
  /** Big number: the counter takes a plain number plus prefix/suffix. */
  counter: { value: number; prefix?: string; suffix?: string; decimals?: number } | null
  formatMonth: (v: number) => string
  context: string
  lowerIsBetter?: boolean
  noChange?: boolean
  target?: { value: number; goal: number }
}

function cardsFor(kind: UnitKind, pts: UnitMonthPoint[], fuelTarget: number): Card[] {
  const sum = (f: (p: UnitMonthPoint) => number) => pts.reduce((a, p) => a + f(p), 0)
  const km = sum(kmOf)
  const cost = sum((p) => p.totalCostCadMinor)
  const money = (minor: number) => ({ value: Math.round(Math.abs(dollars(minor))), prefix: minor < 0 ? '−$' : '$' })
  const perKm = (c: number, k: number) => (k > 0 ? c / k : null)
  const costPerKm = perKm(cost, km)
  const cpkCard: Omit<Card, 'context'> = {
    label: 'Cost per km',
    monthly: pts.map((p) => perKm(p.totalCostCadMinor, kmOf(p))),
    total: costPerKm,
    counter: costPerKm == null ? null : { value: costPerKm / 100, prefix: '$', decimals: 2 },
    formatMonth: (v) => `$${(v / 100).toFixed(2)}`,
    lowerIsBetter: true,
  }
  if (kind === 'truck') {
    const earnings = sum((p) => p.earningsCadMinor)
    const margin = earnings - cost
    const litres = sum((p) => p.fuelL)
    const kmPerL = litres > 0 ? sum((p) => p.km) / litres : null
    return [
      { label: 'Earnings', monthly: pts.map((p) => p.earningsCadMinor), total: earnings, counter: money(earnings), formatMonth: formatMinor, context: 'Approved trips, from linked dispatches' },
      { label: 'Total cost', monthly: pts.map((p) => p.totalCostCadMinor), total: cost, counter: money(cost), formatMonth: formatMinor, context: 'Fuel, repairs, tolls, driver pay', lowerIsBetter: true },
      { label: 'Margin', monthly: pts.map((p) => p.marginCadMinor ?? 0), total: margin, counter: money(margin), formatMonth: formatMinor, context: earnings > 0 ? `${Math.round((margin / earnings) * 100)}% of earnings` : 'Earnings minus costs' },
      { ...cpkCard, context: km > 0 ? `${formatInt(km)} km${pts.some((p) => p.samsaraKm != null) ? ' (Samsara)' : ''}` : 'Needs approved trips' },
      {
        label: 'Fuel economy',
        monthly: pts.map((p) => (p.fuelL > 0 ? p.km / p.fuelL : null)),
        total: kmPerL,
        counter: kmPerL == null ? null : { value: kmPerL, suffix: '\u00a0km/L', decimals: 2 },
        formatMonth: (v) => formatKmPerLitre(v),
        context: `Target ${fuelTarget.toFixed(1)} km/L`,
        target: kmPerL == null ? undefined : { value: kmPerL, goal: fuelTarget },
      },
    ]
  }
  const reefer = sum((p) => p.reeferL)
  const trips = sum((p) => p.trips)
  const repairs = sum((p) => p.repairsCadMinor)
  return [
    { label: 'Total cost', monthly: pts.map((p) => p.totalCostCadMinor), total: cost, counter: money(cost), formatMonth: formatMinor, context: 'Reefer fuel, repairs, tolls', lowerIsBetter: true },
    { label: 'Reefer fuel', monthly: pts.map((p) => p.reeferL), total: reefer, counter: { value: Math.round(reefer), suffix: '\u00a0L' }, formatMonth: (v) => `${formatInt(Math.round(v))} L`, context: `${formatMinor(sum((p) => p.fuelCadMinor))} charged to this trailer`, lowerIsBetter: true },
    { label: 'Trips pulled', monthly: pts.map((p) => p.trips), total: trips, counter: { value: trips }, formatMonth: (v) => `${v} trip${v === 1 ? '' : 's'}`, context: km > 0 ? `${formatInt(km)} km behind trucks` : 'No approved trips', noChange: true },
    { label: 'Maintenance', monthly: pts.map((p) => p.repairsCadMinor), total: repairs, counter: money(repairs), formatMonth: formatMinor, context: 'Approved work orders and POs', lowerIsBetter: true, noChange: true },
    { ...cpkCard, context: 'Pulled km' },
  ]
}

function MetricCard({ card, points, sel }: { card: Card; points: UnitMonthPoint[]; sel: number }) {
  const cur = card.monthly[sel]
  const prev = sel > 0 ? card.monthly[sel - 1] : null
  const change = card.noChange || cur == null || prev == null || prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 100)
  const good = change == null ? null : card.lowerIsBetter ? change <= 0 : change >= 0
  const max = Math.max(1e-9, ...card.monthly.map((v) => Math.abs(v ?? 0)))
  return (
    <article className="min-w-0 rounded-[14px] border border-line bg-surface px-[18px] py-4 shadow-[var(--shadow-resting)]">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <span className="truncate text-[13px] text-fg-2">{card.label}</span>
        {change != null && (
          <Badge size="sm" tone={good ? 'success' : 'danger'} title={`${monthLabel(points[sel]!.month)} vs ${monthLabel(points[sel - 1]!.month)}`}>
            {`${change > 0 ? '+' : ''}${change}%`}
          </Badge>
        )}
      </div>
      <div className={cn('text-[26px] leading-tight font-semibold tracking-[-.02em] tabular', card.label === 'Margin' && (card.total ?? 0) < 0 && 'text-error')}>
        {card.counter ? <AnimatedCounter value={card.counter.value} prefix={card.counter.prefix} suffix={card.counter.suffix} decimals={card.counter.decimals} locale="en-CA" /> : <span className="text-fg-3">—</span>}
      </div>
      <p className="mt-2 truncate text-[12.5px] text-fg-3">{card.context}</p>
      {card.target && (
        <div className="relative mt-2 h-1.5 rounded-full bg-muted" aria-hidden>
          <span className={cn('absolute inset-y-0 left-0 rounded-full', card.target.value >= card.target.goal ? 'bg-approved' : 'bg-review')} style={{ width: `${Math.min(100, (card.target.value / (card.target.goal * 1.15)) * 100)}%` }} />
          <span className="absolute -inset-y-[3px] w-0.5 rounded-full bg-fg" style={{ left: `${(1 / 1.15) * 100}%` }} />
        </div>
      )}
      {points.length > 1 && (
        <>
          <div className="mt-3 flex h-[34px] items-end gap-1" role="img" aria-label={`${card.label} by month`}>
            {card.monthly.map((v, i) => (
              <span
                key={points[i]!.month}
                title={`${monthLabel(points[i]!.month)}${points[i]!.partial ? ' (part month)' : ''}: ${v == null ? '—' : card.formatMonth(v)}`}
                className={cn('min-h-0.5 flex-1 rounded-t-[3px] rounded-b-[1px]', (v ?? 0) < 0 ? (i === sel ? 'bg-error' : 'bg-error/35') : i === sel ? 'bg-accent/85' : 'bg-accent/20')}
                style={{ height: `${v == null ? 4 : Math.max(6, (Math.abs(v) / max) * 100)}%` }}
              />
            ))}
          </div>
          <div className="mt-1 flex gap-1" aria-hidden>
            {points.map((p, i) => (
              <span key={p.month} className={cn('flex-1 text-center text-[10.5px]', i === sel ? 'font-semibold text-fg' : 'text-fg-3')}>
                {points.length > 8 ? short(p.month)[0] : short(p.month)}
              </span>
            ))}
          </div>
        </>
      )}
    </article>
  )
}

/** The month chips and the cards. `month` is the picked month (YYYY-MM) or null for the default. */
export function UnitMonthCards({ unitId, kind, month, onMonth }: { unitId: string; kind: UnitKind; month: string | null; onMonth: (m: string) => void }) {
  const f = useGlobalFilters()
  const q = useUnitMonthlySeries(unitId)
  const points = useMemo(() => q.data?.points ?? [], [q.data])
  const sel = pickedIndex(points, month)
  const fuelTarget = useFuelTargetValue()
  const cards = useMemo(() => cardsFor(kind, points, fuelTarget), [kind, points, fuelTarget])

  if (isFailed(q)) return <LoadFailed query={q} what="monthly numbers" className="rounded-panel border border-line bg-surface" />
  return (
    <section aria-label="Month by month" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <h2 className="text-[15px] font-semibold">{rangeLabel(f.from, f.to)}</h2>
          <span className="text-[13px] text-fg-3">
            {points.length} month{points.length === 1 ? '' : 's'} · approved records · bars are month by month
          </span>
        </div>
        {points.length > 0 && (
          <div role="tablist" aria-label="Month" className="flex max-w-full flex-wrap gap-0.5 rounded-[10px] border border-line bg-muted p-[3px]">
            {points.map((p, i) => (
              <button
                key={p.month}
                type="button"
                role="tab"
                aria-selected={i === sel}
                title={p.partial ? `${monthLabel(p.month)}: part of the month is outside the range, or it is not over yet` : monthLabel(p.month)}
                className={cn('inline-flex items-center gap-1.5 rounded-[7px] px-[11px] py-[5px] text-[13px] font-medium', i === sel ? 'bg-surface text-fg shadow-[0_1px_2px_oklch(0%_0_0/.1)]' : 'text-fg-2 hover:text-fg')}
                onClick={() => onMonth(p.month)}
              >
                {short(p.month)}
                {p.partial && <span className="size-1.5 rounded-full bg-review" aria-hidden />}
              </button>
            ))}
          </div>
        )}
      </div>
      {!q.data ? (
        <StatsSkeleton count={5} className="md:grid-cols-5" />
      ) : (
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-5">
          {cards.map((c) => (
            <MetricCard key={c.label} card={c} points={points} sel={sel} />
          ))}
        </div>
      )}
    </section>
  )
}

/** The picked month's index: the one asked for if it is in range, else the last complete month, else the last one. */
export function pickedIndex(points: Pick<UnitMonthPoint, 'month' | 'partial'>[], month: string | null): number {
  const asked = month ? points.findIndex((p) => p.month === month) : -1
  if (asked >= 0) return asked
  for (let i = points.length - 1; i >= 0; i--) if (!points[i]!.partial) return i
  return Math.max(0, points.length - 1)
}

function rangeLabel(from: string, to: string) {
  const fmt = (iso: string, year: boolean) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })
  return from.slice(0, 4) === to.slice(0, 4) ? `${fmt(from, false)}–${fmt(to, true)}` : `${fmt(from, true)}–${fmt(to, true)}`
}
