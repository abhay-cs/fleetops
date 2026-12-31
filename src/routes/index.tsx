import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { formatCadCompact, monthLabel } from '@shared/format'
import { DonutChart } from '@/registry/components/donut-chart/donut-chart'
import { LineChart } from '@/registry/components/line-chart/line-chart'
import { NeedsAttentionList } from '~/components/domain/NeedsAttentionList'
import { KpiCard } from '~/components/ops/KpiCard'
import { DonutSkeleton, isFailed, isWaiting, ListSkeleton, LoadFailed } from '~/components/ops/Loading'
import { ApprovedOnlyNote, Page, PageHeader, Panel } from '~/components/ops/Page'
import { StatusPill } from '~/components/ops/StatusPill'
import { isComingSoon } from '~/lib/comingSoon'
import { useGlobalFilters } from '~/lib/filters'
import { useAttention, useDocuments, useFleet, useMetrics } from '~/lib/queries'
import { dashboardMetrics, metrics as metricDefs } from '~/modules/metrics'

export const Route = createFileRoute('/')({ component: Dashboard })

function Dashboard() {
  const f = useGlobalFilters()
  const attention = useAttention()
  const metrics = useMetrics()
  const fleet = useFleet()
  const queue = useDocuments('queue')

  // Everything left out of the cards: trip sheets and the records behind the spend numbers (the card rows overlap each other).
  const excludedOf = (id: string) => metrics.data?.find((m) => m.id === id)?.excludedRows ?? 0
  const excluded = metrics.data ? excludedOf(metricDefs.earnings.id) + excludedOf(metricDefs.spendTotal.id) : undefined
  const trend = fleet.data?.trend.map((p) => ({ key: p.month, label: monthLabel(p.month), values: { trucks: p.values.trucks! / 100, trailers: p.values.trailers! / 100, shop: p.values.shop! / 100 } }))

  return (
    <Page>
      <PageHeader
        title="Dashboard"
        description={`${f.from} to ${f.to}${f.kind !== 'all' ? ` · ${f.kind}s only` : ''}`}
        meta={<ApprovedOnlyNote excluded={excluded} />}
      />

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel
          className="xl:col-span-2"
          title="Needs attention"
          description="Ranked: errors first, then the largest piles"
          bodyClassName="p-0"
          action={attention.data && <span className="text-xs text-fg-3 tabular">{attention.data.length} items</span>}
        >
          {isFailed(attention) ? <LoadFailed query={attention} what="attention list" /> : <NeedsAttentionList items={attention.data} loading={isWaiting(attention)} limit={8} />}
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="Capture queue" action={<Link to="/review" className="inline-flex items-center gap-0.5 text-xs text-accent hover:underline">Open <ArrowRight className="size-3" /></Link>} bodyClassName="p-0">
            <ul className="divide-y divide-line-subtle">
              {(queue.data ?? []).slice(0, 5).map((d) => (
                <li key={d.id}>
                  <Link to="/review/$documentId" params={{ documentId: d.id }} className="flex items-center gap-2 px-4 py-2 text-[13px] hover:bg-muted">
                    <StatusPill status={d.status} compact />
                    <span className="min-w-0 flex-1 truncate">{d.recordLabel ?? ({ work_order: 'Work order photo', purchase_order: 'Receipt photo', trip_sheet: 'Trip envelope', fuel_receipt: 'Fuel receipt' } as const)[d.docType]}</span>
                    <span className="text-[11px] text-fg-3">{d.sourceChannel}</span>
                  </Link>
                </li>
              ))}
              {isWaiting(queue) && (
                <li className="fleet-loading" role="status" aria-label="Loading capture queue">
                  <ListSkeleton rows={4} numbered={false} />
                </li>
              )}
            </ul>
            {isFailed(queue) && <LoadFailed query={queue} what="capture queue" />}
            {queue.data && queue.data.length > 5 && <p className="border-t border-line-subtle px-4 py-2 text-xs text-fg-3">+{queue.data.length - 5} more in the queue</p>}
          </Panel>
        </div>
      </div>

      {isFailed(metrics) ? (
        <Panel><LoadFailed query={metrics} what="KPIs" /></Panel>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {dashboardMetrics.map((def) => (
            <KpiCard key={def.id} def={def} value={metrics.data?.find((m) => m.id === def.id)} loading={isWaiting(metrics)} />
          ))}
        </div>
      )}

      {isComingSoon('fleetCharts') ? null : isFailed(fleet) ? (
        <Panel title="Maintenance spend"><LoadFailed query={fleet} what="spend charts" /></Panel>
      ) : (
      <div className="grid gap-4 xl:grid-cols-3">
        <Panel className="xl:col-span-2" title="Maintenance spend by month" description="CAD · approved POs and outside-shop work orders">
          <LineChart
            label="Maintenance spend by month"
            data={trend ?? []}
            loading={isWaiting(fleet)}
            height={240}
            unit="CAD"
            categoryLabel="Month"
            series={[
              { key: 'trucks', label: 'Trucks', area: true },
              { key: 'trailers', label: 'Trailers' },
              { key: 'shop', label: 'Shop & stock', dashed: true },
            ]}
            formatValue={(v) => formatCadCompact(v * 100)}
            formatTick={(v) => formatCadCompact(v * 100)}
          />
        </Panel>
        <Panel title="Spend by category" description="In the selected range">
          {isWaiting(fleet) ? (
            <div className="fleet-loading" role="status" aria-label="Loading spend by category"><DonutSkeleton size={180} /></div>
          ) : (
            <DonutChart
              label="Spend by category"
              data={(fleet.data?.categories ?? []).map((c) => ({ key: c.key, label: c.label, value: c.spendCadMinor / 100 }))}
              totalLabel="Total spend"
              size={180}
              formatValue={(v) => formatCadCompact(v * 100)}
              emptyLabel="No approved spend in range"
            />
          )}
        </Panel>
      </div>
      )}
    </Page>
  )
}
