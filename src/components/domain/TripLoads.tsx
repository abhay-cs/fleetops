// Loads on a trip envelope: the dispatches it carried (review: pick / confirm them) and the legs they make up
// (one per load plus the empty miles), with fuel and costs per leg. Earnings come from the dispatch prices.
import { Link } from '@tanstack/react-router'
import { formatInt, formatLitres, formatMinor, formatPerMile } from '@shared/format'
import { perMile, plannedMiles } from '@shared/tripLink'
import type { Dispatch, LoadSuggestion, Money as MoneyBlock, Trip, TripLegView, TripLoad } from '@shared/types'
import { Money } from '~/components/ops/Money'
import { PerMile } from '~/components/ops/PerMile'
import { cn } from '~/lib/utils'

/** One row in the review list: a linked load, or a suggestion not linked yet. */
export interface LoadRow {
  dispatchId: string
  number: string
  customer: string
  from: string
  to: string
  pickupOn: string
  rate: MoneyBlock
  plannedMiles: number | null
  /** Why it is listed: "On this envelope", "Same trip # 7123", "Same truck, dates match". */
  reason: string
  /** The trip number on the envelope matches. */
  exact: boolean
}

/** Linked loads first, then suggestions not linked yet (best first). */
export function loadRows(linked: TripLoad[], suggestions: LoadSuggestion[] | undefined): LoadRow[] {
  const rows: LoadRow[] = linked.map((l) => ({ dispatchId: l.dispatchId, number: l.number, customer: l.customer.name, from: l.from, to: l.to, pickupOn: l.pickupOn, rate: l.rate, plannedMiles: l.plannedMiles, reason: l.linkedBy === 'trip_number' ? `Same trip # ${l.number}` : 'Linked at review', exact: l.linkedBy === 'trip_number' }))
  for (const s of suggestions ?? [])
    if (!rows.some((r) => r.dispatchId === s.dispatchId))
      rows.push({ dispatchId: s.dispatchId, number: s.number, customer: s.customer.name, from: s.from, to: s.to, pickupOn: s.pickupOn, rate: s.rate, plannedMiles: s.plannedMiles, reason: s.reason, exact: s.score >= 1 })
  return rows
}

/** Earnings from the chosen loads (CAD); null when none is chosen or one has no CAD amount yet. */
export function chosenRevenue(rows: LoadRow[], chosen: string[]): number | null {
  const picked = rows.filter((r) => chosen.includes(r.dispatchId))
  if (!picked.length || picked.some((r) => r.rate.amountCadMinor == null)) return null
  return picked.reduce((s, r) => s + r.rate.amountCadMinor!, 0)
}

export function LoadPicker({ rows, chosen, onChange, miles, cur, loading, disabled }: { rows: LoadRow[]; chosen: string[]; onChange: (ids: string[]) => void; miles: number | null; cur: 'cad' | 'orig'; loading: boolean; disabled?: boolean }) {
  const revenue = chosenRevenue(rows, chosen)
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])
  if (!rows.length)
    return <p className="rounded-control border border-dashed border-line bg-surface px-3 py-2.5 text-[12.5px] text-fg-2">{loading ? 'Looking for this envelope’s dispatches…' : 'No dispatch matches this envelope’s trip numbers, truck or dates.'}</p>
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-line-subtle overflow-hidden rounded-control border border-line bg-surface">
        {rows.map((r) => {
          const on = chosen.includes(r.dispatchId)
          return (
            <li key={r.dispatchId}>
              <label className={cn('flex cursor-pointer items-start gap-2.5 px-3 py-2', on ? 'bg-accent-subtle/40' : 'hover:bg-muted', disabled && 'cursor-default')}>
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-(--accent)" checked={on} disabled={disabled} onChange={() => toggle(r.dispatchId)} aria-label={`Trip ${r.number} on this envelope`} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="num text-[13px] font-semibold">Trip {r.number}</span>
                    <span className="truncate text-[13px]">{r.customer}</span>
                  </span>
                  <span className="block truncate text-[12px] text-fg-2">
                    {r.from} → {r.to} · {r.pickupOn}
                    {r.plannedMiles != null && <> · {formatInt(r.plannedMiles)} mi planned</>}
                  </span>
                  <span className={cn('mt-0.5 inline-block rounded px-1.5 text-[11px]', r.exact ? 'bg-approved-bg text-approved' : 'bg-review-bg text-review')}>{r.reason}</span>
                </span>
                <span className="shrink-0 text-right">
                  <Money money={r.rate} mode={cur} className="block text-[13px] font-medium" />
                  <PerMile money={r.rate} miles={r.plannedMiles} mode={cur} className="block text-[11.5px] text-fg-3" />
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-control bg-surface px-3 py-2">
        <span className="text-[12.5px] text-fg-2">Earnings (from dispatch)</span>
        <span className="num text-[14px] font-semibold">
          {revenue == null ? <span className="font-normal text-fg-3">Tick the loads on this envelope</span> : formatMinor(revenue)}
          {revenue != null && miles != null && miles > 0 && <span className="ml-2 text-[12px] font-normal text-fg-2">{formatPerMile(perMile(revenue, miles))} over {formatInt(Math.round(miles))} mi driven</span>}
        </span>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ legs

const money = (minor: number) => (minor ? formatMinor(minor) : '—')

/** Per-leg table: which customer each stretch of the envelope was for, and what it earned and cost. */
export function LegsTable({ trip }: { trip: Trip }) {
  const legs = trip.legs
  if (!trip.loads.length && legs.every((l) => l.kind === 'empty')) return null
  const total = (f: (l: TripLegView) => number) => legs.reduce((s, l) => s + f(l), 0)
  const miles = total((l) => l.miles)
  const revenue = total((l) => l.revenueCadMinor ?? 0)
  return (
    <section className="space-y-2" aria-label="Legs">
      <h3 className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">Legs · per load</h3>
      <div className="-mx-1 overflow-x-auto px-1">
        <table className="w-full min-w-[720px] text-[12.5px] [&_td.num]:whitespace-nowrap">
          <thead>
            <tr className="border-b border-line text-left text-[11.5px] text-fg-3">
              <th className="py-1.5 pr-2 font-medium">Leg</th>
              <th className="py-1.5 pr-2 text-right font-medium">Miles</th>
              <th className="py-1.5 pr-2 text-right font-medium">Revenue</th>
              <th className="py-1.5 pr-2 text-right font-medium">$/mi</th>
              <th className="py-1.5 pr-2 text-right font-medium">Diesel</th>
              <th className="py-1.5 pr-2 text-right font-medium">Fuel $</th>
              <th className="py-1.5 pr-2 text-right font-medium">Reefer $</th>
              <th className="py-1.5 pr-2 text-right font-medium">Tolls + other</th>
              <th className="py-1.5 text-right font-medium">Margin</th>
            </tr>
          </thead>
          <tbody>
            {legs.map((l, i) => (
              <tr key={l.dispatchId ?? `empty-${i}`} className="border-b border-line-subtle align-top">
                <td className="py-1.5 pr-2">
                  {l.kind === 'loaded' ? (
                    <>
                      <Link to="/dispatch/$dispatchId" params={{ dispatchId: l.dispatchId! }} className="font-medium hover:text-accent hover:underline">
                        Trip {l.number} · {l.customer}
                      </Link>
                      <span className="block text-[11.5px] text-fg-3">
                        {l.from} → {l.to}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-fg-2">Empty miles</span>
                      {l.runs.length ? (
                        <span className="block text-[11.5px] text-fg-3">
                          {l.runs.map((r) => (
                            <span key={r.dispatchId} className="block">
                              {r.from} → {r.to}: {formatInt(r.miles)} mi, {formatMinor(r.costCadMinor)} charged to trip {r.number}
                            </span>
                          ))}
                          {l.miles > l.runs.reduce((s, r) => s + r.miles, 0) && <span className="block">Other empty miles: {formatInt(l.miles - l.runs.reduce((s, r) => s + r.miles, 0))} mi</span>}
                        </span>
                      ) : (
                        <span className="block text-[11.5px] text-fg-3">No load: to a pickup or back to the yard</span>
                      )}
                    </>
                  )}
                </td>
                <td className="num py-1.5 pr-2 text-right">{formatInt(l.miles)}</td>
                <td className="num py-1.5 pr-2 text-right">{l.revenueCadMinor == null ? '—' : formatMinor(l.revenueCadMinor)}</td>
                <td className="num py-1.5 pr-2 text-right">{formatPerMile(perMile(l.revenueCadMinor, l.miles))}</td>
                <td className="num py-1.5 pr-2 text-right">{l.dieselL ? formatLitres(l.dieselL) : '—'}</td>
                <td className="num py-1.5 pr-2 text-right">{money(l.fuelCadMinor)}</td>
                <td className="num py-1.5 pr-2 text-right">{money(l.reeferCadMinor)}</td>
                <td className="num py-1.5 pr-2 text-right">{money(l.tollsCadMinor + l.otherCadMinor)}</td>
                <td className={cn('num py-1.5 text-right font-medium', l.marginCadMinor < 0 && 'text-error')}>{formatMinor(l.marginCadMinor)}
                  {l.kind === 'loaded' && l.deadMilesCadMinor > 0 && <span className="block text-[11.5px] font-normal text-fg-3">after {formatMinor(l.deadMilesCadMinor)} dead miles</span>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="text-[12.5px] font-semibold">
              <td className="py-1.5 pr-2">Trip</td>
              <td className="num py-1.5 pr-2 text-right">{formatInt(miles)}</td>
              <td className="num py-1.5 pr-2 text-right">{formatMinor(revenue)}</td>
              <td className="num py-1.5 pr-2 text-right">{formatPerMile(perMile(revenue, miles))}</td>
              <td className="num py-1.5 pr-2 text-right">{formatLitres(total((l) => l.dieselL))}</td>
              <td className="num py-1.5 pr-2 text-right">{formatMinor(total((l) => l.fuelCadMinor))}</td>
              <td className="num py-1.5 pr-2 text-right">{formatMinor(total((l) => l.reeferCadMinor))}</td>
              <td className="num py-1.5 pr-2 text-right">{formatMinor(total((l) => l.tollsCadMinor + l.otherCadMinor))}</td>
              <td className="num py-1.5 text-right">{formatMinor(total((l) => l.marginCadMinor))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-[11.5px] text-fg-3">
        All CAD. Diesel and DEF are split by miles (Samsara fuel per leg replaces this once it's available); reefer fuel and expenses go to the load on their date.
        {trip.legsNote && <span className="mt-0.5 block">{trip.legsNote}</span>}
      </p>
    </section>
  )
}

// ------------------------------------------------------------------ the dispatch record's trip sheet

function Fact({ label, children, tone }: { label: string; children: React.ReactNode; tone?: 'bad' }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">{label}</dt>
      <dd className={cn('mt-0.5 truncate text-[13.5px] font-medium', tone === 'bad' && 'text-error')}>{children}</dd>
    </div>
  )
}

const daysSince = (iso: string) => Math.floor((Date.now() - Date.parse(`${iso}T12:00:00Z`)) / 86_400_000)

/** Planned vs actual for one dispatch, from its leg of the linked envelope; or why there is none yet. */
export function DispatchActualPanel({ d, cur }: { d: Dispatch; cur: 'cad' | 'orig' }) {
  const a = d.actual
  const planned = plannedMiles(d.plannedKm)
  if (!a) {
    const late = daysSince(d.deliveryOn ?? d.pickupOn) > 7
    return (
      <p className={cn('rounded-control px-3 py-2.5 text-[13px]', late ? 'bg-review-bg text-review' : 'bg-muted text-fg-2')}>
        {late ? (
          <>
            <b>No trip sheet yet.</b> Delivered {daysSince(d.deliveryOn ?? d.pickupOn)} days ago: ask the driver for the envelope with trip # {d.number} on it.
          </>
        ) : (
          <>Not in yet. The envelope links here when it’s reviewed: the driver writes trip # {d.number} on it.</>
        )}
      </p>
    )
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <Link to="/trips" search={{ open: a.tripId, focus: a.tripId } as never} className="font-medium text-accent hover:underline">
          {a.tripLabel}
        </Link>
        <span className={cn('rounded px-1.5 text-[11.5px]', a.reviewStatus === 'approved' ? 'bg-approved-bg text-approved' : 'bg-review-bg text-review')}>{a.reviewStatus === 'approved' ? 'Approved' : 'In review'}</span>
        {a.documentId && (
          <Link to="/review/$documentId" params={{ documentId: a.documentId }} className="text-[12px] text-fg-2 hover:text-accent hover:underline">
            Photo
          </Link>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Fact label="Miles planned · driven">
          <span className="num">
            {formatInt(planned)} · {formatInt(a.miles)}
          </span>
        </Fact>
        <Fact label="$/mi planned">
          <PerMile money={d.rate} miles={planned} mode={cur} />
        </Fact>
        <Fact label="$/mi actual">
          <PerMile money={d.rate} miles={a.miles} mode={cur} />
        </Fact>
        <Fact label="Fuel (this load)">{formatMinor(a.fuelCadMinor)}</Fact>
        <Fact label="Tolls + other">{formatMinor(a.tollsOtherCadMinor)}</Fact>
        {a.deadMilesCadMinor != null && <Fact label="Dead miles to pickup">{formatMinor(a.deadMilesCadMinor)}</Fact>}
        <Fact label="Margin" tone={a.marginCadMinor != null && a.marginCadMinor < 0 ? 'bad' : undefined}>
          {formatMinor(a.marginCadMinor)}
          {a.marginCadMinor != null && a.miles > 0 && <span className="ml-1 text-[12px] font-normal text-fg-2">({formatPerMile(perMile(a.marginCadMinor, a.miles))})</span>}
        </Fact>
      </dl>
      <p className="text-[11.5px] text-fg-3">From this load’s leg of the envelope, in CAD. Fuel is the trip’s Petro-Pass fuel split by miles.</p>
    </div>
  )
}
