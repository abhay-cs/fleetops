import { createFileRoute, Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { z } from 'zod'
import { formatMinor } from '@shared/format'
import type { Order } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { SearchField } from '@/registry/components/search-field/search-field'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { OrderStatusBadge, OrdersOff } from '~/components/domain/OrderBits'
import { isFailed, LoadFailed, Loading, TableSkeleton } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useOrders, useOrdersSetting } from '~/lib/queries'

const search = z.object({
  q: z.string().optional().catch(undefined),
  show: z.enum(['open', 'final', 'all']).optional().catch(undefined),
  missing: z.enum(['number']).optional().catch(undefined),
})

export const Route = createFileRoute('/orders/')({ validateSearch: search, component: Orders })

function Orders() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const setting = useOrdersSetting()
  const status = s.show ?? 'open'
  const q = useOrders({ q: s.q, status, missing: s.missing })
  const setSearch = (patch: Partial<typeof s>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })

  if (setting.data && !setting.data.enabled) return <OrdersOff />
  return (
    <Page>
      <PageHeader
        title="Orders"
        description="Orders from TMS and the trips that move them."
        actions={
          <Button onClick={() => void navigate({ to: '/orders/new' })}>
            <Plus className="size-4" /> New order
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-64 flex-1 [&_label]:sr-only">
          <SearchField label="Search orders" placeholder="Order number, trip number or customer" value={s.q ?? ''} onValueChange={(v) => setSearch({ q: v || undefined })} />
        </div>
        <SegmentedControl label="Which orders" value={status} onValueChange={(v) => setSearch({ show: v as typeof status })} options={[{ value: 'open', label: 'Open' }, { value: 'final', label: 'Final' }, { value: 'all', label: 'All' }]} />
        {s.missing && (
          <Button size="sm" variant="ghost" onClick={() => setSearch({ missing: undefined })}>
            Showing orders without a TMS number · show all
          </Button>
        )}
      </div>
      <div className="rounded-panel border border-line bg-surface">
        {isFailed(q) ? (
          <LoadFailed query={q} what="orders" />
        ) : !q.data ? (
          <Loading label="Loading orders">
            <TableSkeleton rows={6} cols={7} />
          </Loading>
        ) : !q.data.length ? (
          <p className="px-4 py-8 text-center text-[13px] text-fg-3">{s.q ? 'No order matches that search.' : 'No orders yet. Start with New order.'}</p>
        ) : (
          <OrderTable orders={q.data} />
        )}
      </div>
    </Page>
  )
}

function OrderTable({ orders }: { orders: Order[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line bg-muted text-left text-[12px] text-fg-2">
            <th className="px-3 py-2 font-medium">Order</th>
            <th className="px-3 py-2 font-medium">Customers</th>
            <th className="px-3 py-2 font-medium">Route</th>
            <th className="px-3 py-2 text-right font-medium">Price</th>
            <th className="px-3 py-2 font-medium">Trips</th>
            <th className="px-3 py-2 text-right font-medium">Margin so far</th>
            <th className="px-3 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id} className="border-b border-line-subtle last:border-0 hover:bg-muted">
              <td className="px-3 py-2.5">
                <Link to="/orders/$orderId" params={{ orderId: o.id }} className="num font-medium text-accent hover:underline">
                  {o.number ?? 'No number yet'}
                </Link>
                <span className="block text-[11.5px] text-fg-3">{o.pickupOn}</span>
              </td>
              <td className="px-3 py-2.5">
                {o.customers[0]?.customer.name ?? '—'}
                {o.customers.length > 1 && <span className="text-fg-3"> +{o.customers.length - 1}</span>}
              </td>
              <td className="px-3 py-2.5">
                {o.origin.city}, {o.origin.region} → {o.destination.city}, {o.destination.region}
                {o.stops.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-fg-2" title={[o.origin, ...o.stops.map((x) => x.location), o.destination].map((p) => p.city).join(' → ')}>
                    +{o.stops.length} {o.stops.length === 1 ? 'stop' : 'stops'}
                  </span>
                )}
              </td>
              <td className="num px-3 py-2.5 text-right">{formatMinor(o.money.priceCadMinor)}</td>
              <td className="px-3 py-2.5">
                {o.tripCount ? (
                  <>
                    {o.tripCount} {o.tripCount === 1 ? 'trip' : 'trips'}
                    <span className="text-fg-3"> · {o.sheetsIn} {o.sheetsIn === 1 ? 'sheet' : 'sheets'} in</span>
                    {o.shared && (
                      <span className="ml-1.5 rounded-full bg-info-bg px-1.5 py-0.5 text-[11px] font-medium text-info" title="A trip on this order also carries another order">
                        shared
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-fg-3">No trips yet</span>
                )}
              </td>
              <td className="num px-3 py-2.5 text-right">{o.tripCount ? formatMinor(o.money.marginCadMinor) : <span className="text-fg-3">—</span>}</td>
              <td className="px-3 py-2.5">
                <OrderStatusBadge status={o.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

