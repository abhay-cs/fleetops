// A plain, readable list of dispatches for the Dispatch home page: when, who, from → to, truck and driver, price.
// The full grid (sorting, export) stays one click away behind "Show all".
import { Link } from '@tanstack/react-router'
import { ArrowRight, ChevronRight } from 'lucide-react'
import { cityName } from '@shared/dispatch'
import { parseIsoDate } from '@shared/format'
import { plannedMiles } from '@shared/tripLink'
import type { Dispatch, Money } from '@shared/types'
import { perMileText } from '~/components/ops/PerMile'

const thisYear = new Date().getFullYear()

/** "Oct 14", or "Oct 14, 2025" outside the current year. */
export function shortDay(iso: string): string {
  const d = parseIsoDate(iso)
  return d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(d.getFullYear() !== thisYear ? { year: 'numeric' } : {}) })
}

const whole = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 })
const cents = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2 })

/** The price as agreed with the customer: "$2,700" or "$4,030 USD". No conversion in a quick list. */
function agreedPrice(m: Money): string {
  if (m.amountOriginalMinor == null) return '—'
  const fmt = m.amountOriginalMinor % 100 === 0 ? whole : cents
  return `${fmt.format(m.amountOriginalMinor / 100)}${m.currencyOriginal === 'USD' ? ' USD' : ''}`
}

export function DispatchList({ rows }: { rows: Dispatch[] }) {
  return (
    <ul className="divide-y divide-line-subtle overflow-hidden rounded-panel border border-line bg-surface">
      {rows.map((d) => (
        <li key={d.id}>
          <Link
            to="/dispatch/$dispatchId"
            params={{ dispatchId: d.id }}
            className="group grid grid-cols-[4.75rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors hover:bg-muted focus-visible:bg-accent-subtle focus-visible:outline-none sm:grid-cols-[4.75rem_minmax(0,1.3fr)_minmax(0,1fr)_9rem_1rem]"
          >
            <span className="min-w-0">
              <span className="block text-[13.5px] font-medium text-fg">{shortDay(d.pickupOn)}</span>
              <span className="block text-[11.5px] text-fg-3">Trip {d.number}</span>
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-medium text-fg">{d.customer.name}</span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1 text-[12.5px] text-fg-2">
                <span>{cityName(d.origin)}</span>
                <ArrowRight className="size-3 shrink-0 text-fg-3" aria-label="to" />
                <span>{cityName(d.destination)}</span>
              </span>
            </span>
            <span className="hidden min-w-0 text-[12.5px] text-fg-2 sm:block">
              <span className="block truncate">{d.unit ? `Truck ${d.unit.unitNumber}` : 'No truck yet'}</span>
              <span className="block truncate text-fg-3">{d.driver?.name ?? 'No driver yet'}</span>
            </span>
            <span className="text-right whitespace-nowrap">
              <span className="num block text-[14px] font-medium text-fg">{agreedPrice(d.rate)}</span>
              <span className="block text-[11.5px] text-fg-3">
                {perMileText(d.rate, plannedMiles(d.plannedKm), 'orig').replace(' USD', '')}
                {d.pricing.type === 'flat' && ' · flat'}
              </span>
            </span>
            <ChevronRight className="hidden size-4 text-fg-3 group-hover:text-accent sm:block" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  )
}
