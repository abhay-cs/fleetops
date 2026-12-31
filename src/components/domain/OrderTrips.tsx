// The order's trips as a plain table (the List view): Trip, Route, Truck and driver, Driver pay, Fuel and costs, Margin.
// + and × show on hover; a dashed row for the dead miles to a trip's pickup, or a red one where nothing is planned between two trips.
import { Link } from '@tanstack/react-router'
import { Plus, X } from 'lucide-react'
import { Fragment } from 'react'
import { formatInt, formatMinor } from '@shared/format'
import { plannedMiles } from '@shared/tripLink'
import type { Location, OrderDetail } from '@shared/types'
import { cn } from '~/lib/utils'

/** The street part of an address: the city is already on the line above. */
const placeStreet = (l: Location) => l.label ?? l.address.split(',')[0]

export function OrderTrips({ order, selected, onSelect, onAddAfter, onRemove }: { order: OrderDetail; selected: string | null; onSelect: (dispatchId: string) => void; onAddAfter: (dispatchId: string) => void; onRemove: (dispatchId: string) => void }) {
  const t = order.trips
  if (!t.length) return <p className="px-4 py-6 text-center text-[13px] text-fg-3">No trips yet. Add the first one: who picks it up, in which truck.</p>
  // A trip's dead miles, when it has any to show.
  const deadOf = (x: OrderDetail['trips'][number]) => (x.dispatch.deadMiles?.from && x.dispatch.deadMiles.miles > 0 ? x.dispatch.deadMiles : null)
  const deadMiles = t.reduce((s, x) => s + (deadOf(x)?.miles ?? 0), 0)
  const deadFuel = (x: OrderDetail['trips'][number]) => x.deadMilesCadMinor - (x.deadMilesPayCadMinor ?? 0)
  const miles = t.reduce((s, x) => s + (plannedMiles(x.dispatch.plannedKm) ?? 0), 0)
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line bg-muted text-left text-[12px] text-fg-2">
            <th className="px-3 py-2 font-medium">Trip</th>
            <th className="px-3 py-2 font-medium">Route</th>
            <th className="px-3 py-2 font-medium">Truck and driver</th>
            <th className="px-3 py-2 text-right font-medium">Driver pay</th>
            <th className="px-3 py-2 text-right font-medium">Fuel and costs</th>
            <th className="px-3 py-2 text-right font-medium">Margin</th>
            <th className="w-16 px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {t.map((x, i) => {
            const d = x.dispatch
            const dead = deadOf(x)
            const openGap = order.gaps.find((g) => g.afterDispatchId === t[i - 1]?.dispatch.id)
            // The truck driving there empty is the plan for that gap.
            const gap = openGap && dead?.prev?.id === openGap.afterDispatchId ? undefined : openGap
            const costs = x.fuelCadMinor + x.tollsOtherCadMinor + x.chargesCadMinor
            const sel = selected === d.id
            return (
              <Fragment key={d.id}>
                {gap && (
                  <tr className="bg-error-bg text-[12px] font-medium text-error">
                    <td colSpan={7} className="px-3 py-1.5">
                      Nothing planned from {gap.from.city} to {gap.to.city}
                    </td>
                  </tr>
                )}
                {dead && (
                  <tr
                    className="cursor-pointer border-y border-dashed border-line-strong align-top text-fg-2 hover:bg-muted"
                    style={{ backgroundImage: 'repeating-linear-gradient(135deg, var(--color-muted) 0 6px, transparent 6px 12px)' }}
                    onClick={() => onSelect(d.id)}
                  >
                    <td className="px-3 py-2">Dead miles</td>
                    <td className="min-w-44 px-3 py-2">
                      {dead.from!.city} → {dead.to.city}
                      <span className="block text-[11.5px] text-fg-3">
                        {placeStreet(dead.from!)} → {placeStreet(dead.to)}
                      </span>
                      <span className="num block text-[11.5px] text-fg-3">
                        {formatInt(dead.miles)} mi{dead.prev ? ` · after trip ${dead.prev.number}` : ' · set by hand'}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {d.unit?.unitNumber ?? '—'} · {d.driver?.name ?? 'no driver'}
                    </td>
                    <td className="num px-3 py-2 text-right">{x.deadMilesPayCadMinor == null ? <span className="text-fg-3">not set</span> : formatMinor(x.deadMilesPayCadMinor)}</td>
                    <td className="num px-3 py-2 text-right">
                      {x.deadMilesSource === 'estimate' && dead.fuelCadMinor == null ? '—' : formatMinor(deadFuel(x))}
                      {x.deadMilesSource === 'estimate' && <span className="block text-[11.5px] text-fg-3">{dead.fuelCadMinor == null ? 'no recent fuel price' : 'fuel estimated'}</span>}
                    </td>
                    <td className="num px-3 py-2 text-right text-error">
                      {formatMinor(-x.deadMilesCadMinor)}
                      <span className="block text-[11.5px] text-fg-3">taken off trip {d.number}</span>
                    </td>
                    <td />
                  </tr>
                )}
                <tr className={cn('group cursor-pointer border-b border-line-subtle align-top hover:bg-muted', sel && 'bg-accent-subtle hover:bg-accent-subtle')} onClick={() => onSelect(d.id)} aria-selected={sel}>
                  <td className="px-3 py-2.5">
                    <b className="num font-semibold">{d.number}</b>
                    <span className="block text-[11.5px] text-fg-3">{d.actual ? (d.actual.reviewStatus === 'approved' ? 'Done' : 'Sheet in') : 'Planned'}</span>
                  </td>
                  <td className="min-w-44 px-3 py-2.5">
                    {x.stops.length > 2 ? x.stops.map((st) => st.location.city).join(' → ') : `${d.origin.city} → ${d.destination.city}`}
                    <span className="num block text-[11.5px] text-fg-3">
                      {formatInt(plannedMiles(d.plannedKm))} mi{x.stops.length > 2 ? ` · ${x.stops.length} stops` : ''}
                      {x.otherOrders.length > 0 && (
                        <>
                          {' · shared with order '}
                          {x.otherOrders.map((o, k) => (
                            <span key={o.id}>
                              {k > 0 && ', '}
                              <Link to="/orders/$orderId" params={{ orderId: o.id }} className="text-accent hover:underline" onClick={(e) => e.stopPropagation()}>
                                {o.number ?? '(no number)'}
                              </Link>
                            </span>
                          ))}
                        </>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    {d.unit?.unitNumber ?? '—'} · {d.driver?.name ?? 'no driver'}
                    {x.ownerOperator && <span className="block text-[11.5px] text-fg-3">Owner-operator</span>}
                  </td>
                  <td className="num px-3 py-2.5 text-right">{x.driverPayCadMinor == null ? <span className="text-fg-3">not set</span> : formatMinor(x.driverPayCadMinor)}</td>
                  <td className="num px-3 py-2.5 text-right">
                    {formatMinor(costs)}
                    {x.fuelSource === 'estimate' && <span className="block text-[11.5px] text-fg-3">fuel estimated</span>}
                  </td>
                  <td className={cn('num px-3 py-2.5 text-right', (x.marginCadMinor ?? 0) < 0 ? 'text-error' : 'text-approved')}>{formatMinor(x.marginCadMinor)}{x.deadMilesCadMinor > 0 && <span className="block text-[11.5px] text-fg-3">after dead miles</span>}</td>
                  <td className="px-2 py-2">
                    <span className={cn('flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100', sel && 'opacity-100')}>
                      <button
                        type="button"
                        className="grid size-6 place-items-center rounded-control border border-line bg-surface text-fg-2 hover:border-accent hover:bg-accent hover:text-on-accent"
                        title="Add a trip after this one"
                        aria-label={`Add a trip after trip ${d.number}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onAddAfter(d.id)
                        }}
                      >
                        <Plus className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        className="grid size-6 place-items-center rounded-control text-fg-3 hover:bg-error-bg hover:text-error"
                        title="Remove trip"
                        aria-label={`Remove trip ${d.number}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onRemove(d.id)
                        }}
                      >
                        <X className="size-3.5" />
                      </button>
                    </span>
                  </td>
                </tr>
              </Fragment>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="bg-muted font-semibold">
            <td className="px-3 py-2">Total</td>
            <td className="num px-3 py-2 font-normal text-fg-3">{formatInt(miles)} mi{deadMiles > 0 && ` + ${formatInt(deadMiles)} dead`}</td>
            <td />
            <td className="num px-3 py-2 text-right">{formatMinor(t.reduce((s, x) => s + (x.driverPayCadMinor ?? 0) + (x.deadMilesPayCadMinor ?? 0), 0))}</td>
            <td className="num px-3 py-2 text-right">{formatMinor(t.reduce((s, x) => s + x.fuelCadMinor + x.tollsOtherCadMinor + x.chargesCadMinor + deadFuel(x), 0))}</td>
            <td className="num px-3 py-2 text-right">{formatMinor(order.money.marginCadMinor)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
