import { Link } from '@tanstack/react-router'
import { Pin, X } from 'lucide-react'
import { formatMinor, monthLabel } from '@shared/format'
import type { PurchaseOrder, UnitProfile, WorkOrder } from '@shared/types'
import { GLOBAL_KEYS } from '~/lib/filters'
import { cn } from '~/lib/utils'

/** First and last day of a "YYYY-MM" month, for links that open a record with the date range set to that month. */
function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` }
}

type Row =
  | { kind: 'wo'; id: string; date: string; text: string; who: string | null; cadMinor: number | null; wo: WorkOrder }
  | { kind: 'po'; id: string; date: string; text: string; who: string | null; cadMinor: number | null; po: PurchaseOrder; forWo: boolean }

/**
 * What one bar of "Maintenance spend by month" is made of: the unit's approved POs and work orders that month. Hover a
 * bar to see it; click the bar to keep it, then click a row to open that work order or PO.
 */
export function MonthSpendRecords({ p, month, pinned, onUnpin }: { p: UnitProfile; month: string | null; pinned: boolean; onUnpin: () => void }) {
  if (!month)
    return <p className="mt-3 border-t border-line-subtle pt-3 text-[12.5px] text-fg-3">Hover a bar to see its work orders and POs. Click the bar to keep the list open.</p>

  const inMonth = (d: string | null) => !!d && d.startsWith(month)
  const pos = p.purchaseOrders.filter((x) => x.reviewStatus === 'approved' && x.poStatus === 'filled' && inMonth(x.poDate))
  const wos = p.workOrders.filter((w) => w.reviewStatus === 'approved' && inMonth(w.openedOn))
  const linkedCost = (woId: string) => {
    const linked = p.purchaseOrders.filter((x) => x.workOrderId === woId && x.reviewStatus === 'approved' && x.money.amountCadMinor != null)
    return linked.length ? linked.reduce((a, x) => a + x.money.amountCadMinor!, 0) : null
  }
  const rows: Row[] = [
    ...wos.map((w): Row => ({ kind: 'wo', id: w.id, date: w.openedOn!, text: w.repairsText ?? 'Work order', who: w.performedByText, cadMinor: w.money.amountCadMinor ?? linkedCost(w.id), wo: w })),
    ...pos.map((x): Row => ({ kind: 'po', id: x.id, date: x.poDate!, text: x.description ?? (x.category ? `${x.category}` : 'Purchase order'), who: x.vendorName ?? x.rawVendorText, cadMinor: x.money.amountCadMinor, po: x, forWo: !!x.workOrderId })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === 'wo' ? -1 : 1))
  const total = pos.reduce((a, x) => a + (x.money.amountCadMinor ?? 0), 0) + wos.reduce((a, w) => a + (w.money.amountCadMinor ?? 0), 0)
  const range = monthRange(month)

  return (
    <section className="mt-3 border-t border-line-subtle pt-3" aria-live="polite">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
        <h3 className="font-semibold text-fg">{monthLabel(month)}</h3>
        <span className="num text-fg-2">{formatMinor(total)}</span>
        <span className="text-fg-3">
          · {pos.length} PO{pos.length === 1 ? '' : 's'}, {wos.length} work order{wos.length === 1 ? '' : 's'}
        </span>
        {pinned ? (
          <button type="button" onClick={onUnpin} className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-fg-2 hover:bg-muted hover:text-fg">
            <Pin className="size-3" /> Kept open <X className="size-3" />
          </button>
        ) : (
          <span className="ml-auto text-[11.5px] text-fg-3">Click the bar to keep this list</span>
        )}
      </div>
      {!rows.length ? (
        <p className="text-[12.5px] text-fg-3">No approved work orders or POs this month.</p>
      ) : (
        <ul className="max-h-72 divide-y divide-line-subtle overflow-auto rounded-lg border border-line-subtle">
          {rows.map((r) => (
            <li key={`${r.kind}:${r.id}`}>
              <Link
                to={r.kind === 'wo' ? '/work-orders' : '/purchase-orders'}
                // Keep the global filters (unit, kind...), set the range to that month, drop this page's own params (tab)
                search={(prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([k]) => (GLOBAL_KEYS as readonly string[]).includes(k))), ...range, open: r.id })}
                className="flex items-center gap-2.5 px-2.5 py-1.5 text-[12.5px] hover:bg-accent-subtle"
              >
                <span className={cn('w-8 shrink-0 rounded px-1 py-0.5 text-center text-[10.5px] font-semibold', r.kind === 'wo' ? 'bg-muted text-fg-2' : 'bg-accent-subtle text-accent')}>
                  {r.kind === 'wo' ? 'WO' : `PO`}
                </span>
                <span className="num w-20 shrink-0 text-fg-3">{r.date}</span>
                <span className="min-w-0 flex-1 truncate text-fg" title={r.text}>
                  {r.kind === 'po' && <span className="num text-fg-2">{r.po.poNumber} · </span>}
                  {r.text}
                </span>
                <span className="hidden w-32 shrink-0 truncate text-fg-2 sm:block">{r.who ?? (r.kind === 'wo' ? 'In-house' : '')}</span>
                {r.kind === 'po' && r.forWo && <span className="shrink-0 rounded bg-muted px-1 text-[10.5px] text-fg-3">on a WO</span>}
                <span className="num w-20 shrink-0 text-right">{r.cadMinor != null ? formatMinor(r.cadMinor) : <span className="text-fg-3">—</span>}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
