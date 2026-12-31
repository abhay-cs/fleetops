import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useMemo, useState } from 'react'
import { z } from 'zod'
import { formatCadCompact, monthLabel } from '@shared/format'
import type { UnitProfile } from '@shared/types'
import { BarChart } from '@/registry/components/bar-chart/bar-chart'
import { DonutChart } from '@/registry/components/donut-chart/donut-chart'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/components/tabs/tabs'
import { DataGrid } from '~/components/ops/DataGrid'
import { FlagChip } from '~/components/ops/FlagChip'
import { LoadFailed, Loading, ProfileSkeleton, isFailed } from '~/components/ops/Loading'
import { Page, Panel } from '~/components/ops/Page'
import { MonthSpendRecords } from '~/components/domain/MonthSpendRecords'
import { MonthlyReport } from '~/components/domain/MonthlyReport'
import { TripPanel } from '~/components/domain/TripPanel'
import { UnitHeader } from '~/components/domain/UnitHeader'
import { pickedIndex, UnitMonthCards } from '~/components/domain/UnitMonthCards'
import { useRecordEditor } from '~/components/domain/useRecordEditor'
import { RouteTab, TelematicsTab, useWarmRoute } from '~/components/domain/UnitTelematics'
import { useGlobalFilters } from '~/lib/filters'
import { useFleetLive, useFuelPurchases, useTrips, useUnitMonthlySeries, useUnitProfile } from '~/lib/queries'
import { fuelColumns } from '~/modules/trips/fuel'
import { tripColumns } from '~/modules/trips/columns'
import { purchaseOrderColumns } from '~/modules/purchase-orders/columns'
import { workOrderColumns } from '~/modules/work-orders/columns'

const search = z.object({
  tab: z.enum(['overview', 'monthly', 'trips', 'fuel', 'telematics', 'route', 'wo', 'po', 'flags']).optional().catch(undefined),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional().catch(undefined),
})

export const Route = createFileRoute('/units/$unitId')({ validateSearch: search, component: UnitProfilePage })

function UnitProfilePage() {
  const { unitId } = Route.useParams()
  const profile = useUnitProfile(unitId)
  const f = useGlobalFilters()

  if (isFailed(profile))
    return (
      <Page>
        <Link to="/units" className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
          <ArrowLeft className="size-4" /> All units
        </Link>
        <Panel><LoadFailed query={profile} what="unit" record /></Panel>
      </Page>
    )
  if (!profile.data)
    return (
      <Page>
        <Loading label="Loading unit profile" retrying={profile.failureCount > 0 && profile.isFetching}>
          <ProfileSkeleton />
        </Loading>
      </Page>
    )
  return <Profile p={profile.data} cur={f.cur} from={f.from} to={f.to} />
}

function Profile({ p, cur, from, to }: { p: UnitProfile; cur: 'cad' | 'orig'; from: string; to: string }) {
  const u = p.unit
  const woEditor = useRecordEditor('work-orders')
  const poEditor = useRecordEditor('purchase-orders')
  const woCols = useMemo(() => workOrderColumns(), [])
  const poCols = useMemo(() => purchaseOrderColumns(cur, 'main'), [cur])
  const live = useFleetLive().data?.find((l) => l.unitId === u.id)
  const warmRoute = useWarmRoute(u.id, u.kind, to)
  const excluded = p.workOrders.filter((w) => w.reviewStatus !== 'approved').length + p.purchaseOrders.filter((x) => x.reviewStatus !== 'approved' && x.poStatus === 'filled').length
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const truck = u.kind === 'truck'
  const tab = s.tab ?? 'monthly'
  const setSearch = (patch: Partial<z.infer<typeof search>>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })
  // One picked month for the whole page: the month chips, the monthly report and the maintenance list. It lives in the
  // URL (`month`), so a shared link opens on the same month; without one, the last complete month of the range.
  const series = useUnitMonthlySeries(u.id).data
  const points = series?.points ?? []
  const picked = points.length ? points[pickedIndex(points, s.month ?? null)]!.month : (s.month ?? null)
  // Maintenance chart: hovering a bar shows that month's records under it; clicking a bar (or a month chip) picks it.
  const [hoverMonth, setHoverMonth] = useState<string | null>(null)
  const inRange = p.spendByMonth.filter((m) => m.month >= from.slice(0, 7) && m.month <= to.slice(0, 7))

  return (
    <Page className="fleet-reveal">
      {u.status !== 'active' && (
        <p className="rounded-panel border border-line bg-muted px-4 py-2.5 text-[13px] text-fg-2">
          {u.status === 'sold' ? 'Sold' : 'Out of service'} since <span className="tabular">{u.activeTo}</span>
          {u.retiredNote && <> · {u.retiredNote}</>}. History is kept; it no longer appears in pickers or fleet lists.
        </p>
      )}
      <UnitHeader p={p} live={live} excluded={excluded} />
      <UnitMonthCards unitId={u.id} kind={u.kind} month={picked} onMonth={(m) => setSearch({ month: m })} />

      <Tabs value={tab} onValueChange={(v) => setSearch({ tab: v as z.infer<typeof search>['tab'] })}>
        <TabsList>
          <TabsTrigger value="monthly">Monthly report</TabsTrigger>
          <TabsTrigger value="trips">{truck ? 'Trips' : 'Trips pulled'}</TabsTrigger>
          {truck && <TabsTrigger value="fuel">Fuel</TabsTrigger>}
          <TabsTrigger value="overview">Maintenance</TabsTrigger>
          {truck && <TabsTrigger value="telematics">Telematics</TabsTrigger>}
          {truck && (
            <TabsTrigger value="route" onPointerEnter={warmRoute} onFocus={warmRoute} onTouchStart={warmRoute}>
              Route
            </TabsTrigger>
          )}
          <TabsTrigger value="wo">Work orders ({p.workOrders.length})</TabsTrigger>
          <TabsTrigger value="po">Purchase orders ({p.purchaseOrders.length})</TabsTrigger>
          <TabsTrigger value="flags">Flags ({p.flags.filter((x) => x.status === 'open').length})</TabsTrigger>
        </TabsList>

        <TabsContent value="monthly" className="mt-4">
          <MonthlyReport unitId={u.id} month={picked} onMonth={(m) => setSearch({ month: m })} />
        </TabsContent>
        <TabsContent value="trips" className="mt-4">
          <UnitTrips unitId={u.id} cur={cur} trailer={!truck} />
        </TabsContent>
        <TabsContent value="fuel" className="mt-4 h-[32rem]">
          <UnitFuel unitId={u.id} cur={cur} />
        </TabsContent>

        <TabsContent value="overview" className="mt-4">
          <div className="grid gap-4 xl:grid-cols-3">
            <Panel className="xl:col-span-2" title="Maintenance spend by month" description="Approved work orders and POs · CAD · the date range">
              <BarChart
                onActiveChange={setHoverMonth}
                onPick={(m) => setSearch({ month: m })}
                selectedKey={picked}
                label="Spend by month"
                period="Date range"
                data={inRange.map((m) => ({ key: m.month, label: monthLabel(m.month), value: Object.values(m.values).reduce((a, b) => a + b, 0) / 100 }))}
                unit="CAD"
                categoryLabel="Month"
                valueLabel="Spend"
                averageLabel="Monthly average"
                height={220}
                formatValue={(v) => formatCadCompact(v * 100)}
              />
              <MonthSpendRecords p={p} month={hoverMonth ?? picked} pinned={!!s.month && (hoverMonth ?? picked) === s.month} onUnpin={() => setSearch({ month: undefined })} />
            </Panel>
            <Panel title="By category" description="In the selected range">
              <DonutChart
                label="Spend by category"
                data={p.spendByCategory.map((c) => ({ key: c.key, label: c.label, value: c.spendCadMinor / 100 }))}
                totalLabel="Total"
                size={160}
                formatValue={(v) => formatCadCompact(v * 100)}
                emptyLabel="No approved spend in range"
              />
            </Panel>
          </div>
        </TabsContent>
        <TabsContent value="telematics" className="mt-4">
          <TelematicsTab unitId={u.id} kind={u.kind} />
        </TabsContent>
        <TabsContent value="route" className="mt-4">
          <RouteTab unitId={u.id} kind={u.kind} rangeTo={to} />
        </TabsContent>
        <TabsContent value="wo" className="mt-4 h-[32rem]">
          <DataGrid ariaLabel={`Work orders for ${u.unitNumber}`} exportName={`unit-${u.unitNumber}_work-orders`} rows={p.workOrders} columns={woCols} getRowId={(w) => w.id} onEdit={(row, field, value, prev) => void woEditor.save(row.id, field, value, prev).catch(() => undefined)} />
        </TabsContent>
        <TabsContent value="po" className="mt-4 h-[32rem]">
          <DataGrid ariaLabel={`Purchase orders for ${u.unitNumber}`} exportName={`unit-${u.unitNumber}_purchase-orders`} rows={p.purchaseOrders} columns={poCols} getRowId={(x) => x.id} onEdit={(row, field, value, prev) => void poEditor.save(row.id, field, value, prev).catch(() => undefined)} />
        </TabsContent>
        <TabsContent value="flags" className="mt-4">
          <ul className="space-y-2">
            {p.flags.length === 0 && <li className="rounded-panel border border-line bg-surface p-6 text-center text-sm text-fg-3">No flags on this unit's records.</li>}
            {p.flags.map((fl) => (
              <li key={fl.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
                <FlagChip rule={fl.rule} severity={fl.severity} />
                <span className="font-medium">{fl.recordLabel}</span>
                <span className="text-fg-2">{fl.detail}</span>
                <span className="ml-auto text-xs text-fg-3 capitalize">{fl.status}</span>
              </li>
            ))}
          </ul>
        </TabsContent>
      </Tabs>
    </Page>
  )
}

function UnitTrips({ unitId, cur, trailer }: { unitId: string; cur: 'cad' | 'orig'; trailer: boolean }) {
  const trips = useTrips(unitId)
  const [open, setOpen] = useState<string | null>(null)
  const columns = useMemo(() => tripColumns(), [])
  const rows = trips.data ?? []
  return (
    <div className="flex h-[32rem] flex-col gap-2">
      {trailer && <p className="text-xs text-fg-3">Trips where this trailer appears on the stops. Reefer fuel bought on those days is charged to the trailer.</p>}
      <DataGrid ariaLabel="Trips for this unit" exportName={`unit-trips_${unitId}`} rows={rows} columns={columns} getRowId={(t) => t.id} loading={trips.isPending} onOpen={(t) => setOpen(t.id)} totalsLabel="Total" />
      <TripPanel trip={rows.find((t) => t.id === open) ?? null} cur={cur} onClose={() => setOpen(null)} />
    </div>
  )
}

function UnitFuel({ unitId, cur }: { unitId: string; cur: 'cad' | 'orig' }) {
  const purchases = useFuelPurchases('all', unitId)
  const columns = useMemo(() => fuelColumns(cur), [cur])
  return <DataGrid ariaLabel="Petro-Pass transactions for this unit" exportName={`unit-fuel_${unitId}`} rows={purchases.data ?? []} columns={columns} getRowId={(p) => p.id} loading={purchases.isPending} totalsLabel="Total" />
}
