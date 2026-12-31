import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, History, Link2, Pencil, Plus } from 'lucide-react'
import { describeDriverPay, describePricing, DISPATCH_FIELD_LABEL, placeName } from '@shared/dispatch'
import { plannedMiles } from '@shared/tripLink'
import type { DispatchDetail } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { deadCostText, deadMilesText } from '~/components/domain/DeadMilesField'
import { Distance, DistancePanel, PlanMap, toPlannedRoute, WorkOrderWarning } from '~/components/domain/DispatchContext'
import { DispatchActualPanel } from '~/components/domain/TripLoads'
import { Fact } from '~/components/domain/RecordPanel'
import { useDispatchPalette } from '~/components/domain/useDispatchPalette'
import { isFailed, LoadFailed, Loading, ProfileSkeleton } from '~/components/ops/Loading'
import { Money } from '~/components/ops/Money'
import { PerMile } from '~/components/ops/PerMile'
import { Page, PageHeader, Panel } from '~/components/ops/Page'
import { UnitChip } from '~/components/ops/UnitChip'
import { useGlobalFilters } from '~/lib/filters'
import { useDispatch, useOrdersEnabled, useRecentWorkOrders, useRoutePlan } from '~/lib/queries'

export const Route = createFileRoute('/dispatch/$dispatchId/')({ component: DispatchRecord })

const when = (iso: string) => new Date(iso).toLocaleString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Winnipeg' })

function DispatchRecord() {
  const { dispatchId } = Route.useParams()
  const q = useDispatch(dispatchId)
  const d = q.data
  useDispatchPalette(d?.customer ?? null)

  return (
    <Page>
      <Link to="/dispatch" search={d ? { customer: d.customer.id } : {}} className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
        <ArrowLeft className="size-4" /> {d ? d.customer.name : 'Dispatch'}
      </Link>
      {isFailed(q) ? (
        <LoadFailed query={q} what="this dispatch" record className="rounded-panel border border-line bg-surface" />
      ) : !d ? (
        <Loading label="Loading dispatch">
          <ProfileSkeleton />
        </Loading>
      ) : (
        <Record d={d} />
      )}
    </Page>
  )
}

function Record({ d }: { d: DispatchDetail }) {
  const f = useGlobalFilters()
  const navigate = Route.useNavigate()
  const route = useRoutePlan(d.origin.id, d.destination.id, d.port?.id ?? null)
  const wos = useRecentWorkOrders(d.unit?.id)
  const planned = toPlannedRoute(route.data, d.origin, d.destination, d.port)
  const ordersOn = useOrdersEnabled()

  return (
    <>
      <PageHeader
        title={
          <span>
            <span className="num">Trip {d.number}</span> <span className="text-fg-3">·</span> {d.customer.name}
          </span>
        }
        meta={
          <span className="inline-flex flex-wrap items-center gap-1.5 text-[13px] text-fg-2">
            {d.origin.city}, {d.origin.region} <ArrowRight className="size-3.5 text-fg-3" aria-hidden /> {d.destination.city}, {d.destination.region}
            {d.port && <span className="text-fg-3">· via {d.port.name}</span>}
            <span className="text-fg-3">· pickup {d.pickupOn}</span>
            {ordersOn &&
              (d.orders ?? []).map((o) => (
                <Link key={o.id} to="/orders/$orderId" params={{ orderId: o.id }} search={{ trip: d.id }} className="rounded-full bg-accent-subtle px-2 py-0.5 text-[12px] font-medium text-accent hover:underline">
                  Part of order {o.number ?? '(no number yet)'}
                </Link>
              ))}
          </span>
        }
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/dispatch/$dispatchId/edit', params: { dispatchId: d.id } })}>
              <Pencil className="size-4" /> Edit
            </Button>
            <Button size="sm" onClick={() => void navigate({ to: '/dispatch/new', search: { customer: d.customer.id, origin: d.destination.id } })}>
              <Plus className="size-4" /> Add next trip
            </Button>
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(24rem,0.85fr)]">
        <div className="min-w-0 space-y-4">
          <Panel title="Details">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <Fact label="Customer">{d.customer.name}</Fact>
              <Fact label="Total">
                <Money money={d.rate} mode={f.cur} />
              </Fact>
              <Fact label="Planned distance">
                <Distance km={d.plannedKm} />
              </Fact>
              <Fact label="Per mile (planned)">
                <PerMile money={d.rate} miles={plannedMiles(d.plannedKm)} mode={f.cur} />
              </Fact>
              <Fact label="Origin">{placeName(d.origin)}</Fact>
              <Fact label="Destination">{placeName(d.destination)}</Fact>
              <Fact label="Port of entry">{d.port?.name ?? <span className="text-fg-3">Domestic</span>}</Fact>
              <Fact label="Driver">{d.driver?.name}</Fact>
              <Fact label="Driver pay">
                {d.driverPay ? (
                  <span title={describeDriverPay(d.driverPay)}>{describeDriverPay(d.driverPay)}</span>
                ) : (
                  <span className="text-fg-3">Not set yet · add it with Edit</span>
                )}
              </Fact>
              <Fact label="Dead miles to pickup">
                {d.deadMiles && <span title={d.deadMiles.from ? `${placeName(d.deadMiles.from)} → ${placeName(d.deadMiles.to)}. About ${deadCostText(d.deadMiles)}.` : undefined}>{deadMilesText(d.deadMiles)}</span>}
              </Fact>
              <Fact label="Unit">{d.unit ? <UnitChip unit={d.unit} /> : null}</Fact>
              <Fact label="Priced">
                <span title={describePricing(d.pricing, d.rate.currencyOriginal ?? 'CAD')}>{describePricing(d.pricing, d.rate.currencyOriginal ?? 'CAD')}</span>
              </Fact>
              <Fact label="Planned pickup">{d.pickupOn}</Fact>
              <Fact label="Planned delivery">{d.deliveryOn}</Fact>
              <Fact label="Created">
                <span title={d.createdBy}>
                  {when(d.createdAt)} · {d.createdBy.split('@')[0]}
                </span>
              </Fact>
            </dl>
            <p className="mt-3 border-t border-line-subtle pt-3 text-[12px] text-fg-3">
              Addresses: {d.origin.address} → {d.destination.address}
            </p>
          </Panel>

          <Panel title="Trip sheet" description="What actually happened on this load, from the envelope it went on." action={<Link2 className="size-4 text-fg-3" aria-hidden />}>
            <DispatchActualPanel d={d} cur={f.cur} />
          </Panel>

          <Panel title="Edit history" description="Price, currency, places, port, driver, driver pay, unit and dead-mile changes." action={<History className="size-4 text-fg-3" aria-hidden />} bodyClassName="p-0">
            {d.edits.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-fg-3">No changes since it was created.</p>
            ) : (
              <ol className="divide-y divide-line-subtle">
                {d.edits.map((e) => (
                  <li key={e.id} className="grid gap-0.5 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-baseline sm:gap-3">
                    <span className="text-[12px] font-medium text-fg-2">{DISPATCH_FIELD_LABEL[e.field]}</span>
                    <span className="min-w-0 text-[13px] break-words">
                      <span className="text-fg-3 line-through decoration-fg-3/50">{e.oldValue ?? 'empty'}</span>
                      <ArrowRight className="mx-1.5 inline size-3 text-fg-3" aria-hidden />
                      <span className="font-medium text-fg">{e.newValue ?? 'empty'}</span>
                    </span>
                    <span className="text-[11.5px] text-fg-3" title={e.editedBy}>
                      {e.editedBy.split('@')[0]} · {when(e.editedAt)}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        <aside className="min-w-0 space-y-4" aria-label="Route">
          <PlanMap planned={planned} loading={route.isFetching} className="h-72" />
          <WorkOrderWarning unit={d.unit} workOrders={wos.data} />
          <DistancePanel plan={route.data} loading={route.isFetching} savedKm={d.plannedKm} />
        </aside>
      </div>
    </>
  )
}
