import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { FileSpreadsheet, Fuel } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { formatCadCompact, formatMinor, monthLabel } from '@shared/format'
import type { FleetAnalytics, UnitMonthlyReport } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { MonthPicker, monthName, reportSheet } from '~/components/domain/MonthlyReport'
import { FleetMilesSplitPanel } from '~/components/domain/MilesSplit'
import { LineChart } from '@/registry/components/line-chart/line-chart'
import { ComingSoon } from '~/components/ops/ComingSoon'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { ExplainPopover } from '~/components/ops/KpiCard'
import { BarsSkeleton, isFailed, isWaiting, LoadFailed, Loading } from '~/components/ops/Loading'
import { ApprovedOnlyNote, Page, PageHeader, Panel } from '~/components/ops/Page'
import { UnitChip } from '~/components/ops/UnitChip'
import { isComingSoon } from '~/lib/comingSoon'
import { useGlobalFilters } from '~/lib/filters'
import { api } from '~/lib/api'
import { downloadWorkbook } from '~/lib/export'
import { useFleet, useFleetMonthly, useFleetTelematics, useFuelTargetValue } from '~/lib/queries'
import { fleetMonthColumns } from '~/modules/trips/columns'
import { cn } from '~/lib/utils'
import { metrics } from '~/modules/metrics'

export const Route = createFileRoute('/analytics')({ component: Analytics })

type RankRow = FleetAnalytics['ranking'][number]
const OWNERSHIP = { owned: 'Owned', leased: 'Leased', owner_operator: 'Owner-op' }

const rankColumns: GridColumn<RankRow>[] = [
  { id: 'rank', header: '#', width: 48, align: 'right', sortable: false, value: () => null, cell: () => null, hideInExport: true },
  { id: 'unit', header: 'Unit', width: 110, value: (r) => r.unit.unitNumber, cell: (r) => <UnitChip unit={r.unit} /> },
  { id: 'ownership', header: 'Ownership', width: 110, value: (r) => (r.ownership ? OWNERSHIP[r.ownership] : '') },
  { id: 'spend', header: 'Spend (CAD)', width: 130, align: 'right', value: (r) => r.spendCadMinor, cell: (r) => <span className="num">{formatMinor(r.spendCadMinor)}</span>, exportValue: (r) => r.spendCadMinor / 100 },
  { id: 'wos', header: 'Work orders', width: 110, align: 'right', value: (r) => r.workOrders, cell: (r) => <span className="num">{r.workOrders}</span> },
  { id: 'cpk', header: 'Cost / km', width: 110, align: 'right', value: (r) => r.costPerKmCadMinor, cell: (r) => <span className="num">{r.costPerKmCadMinor != null ? formatMinor(Math.round(r.costPerKmCadMinor)) : '—'}</span>, exportValue: (r) => (r.costPerKmCadMinor == null ? null : r.costPerKmCadMinor / 100) },
]

function Analytics() {
  const f = useGlobalFilters()
  const fleet = useFleet()
  const d = fleet.data

  const columns = useMemo<GridColumn<RankRow>[]>(() => {
    const index = new Map(d?.ranking.map((r, i) => [r.unit.id, i + 1]))
    return rankColumns.map((c) => (c.id === 'rank' ? { ...c, cell: (r: RankRow) => <span className="text-xs text-fg-3 tabular">{index.get(r.unit.id)}</span> } : c))
  }, [d])

  const soon = isComingSoon('fleetCharts')
  if (!soon && isFailed(fleet))
    return (
      <Page>
        <PageHeader title="Fleet analytics" description={`${f.from} to ${f.to}. Compare segments, then drill into a unit.`} />
        <Panel><LoadFailed query={fleet} what="fleet analytics" /></Panel>
      </Page>
    )

  const maxPerUnit = Math.max(1, ...(d?.segments.map((s) => s.perUnitCadMinor) ?? [1]))

  return (
    <Page>
      <PageHeader title="Fleet analytics" description={`${f.from} to ${f.to}. Compare segments, then drill into a unit.`} meta={<ApprovedOnlyNote />} />

      {soon ? null : (
        <>
          <div className="grid gap-4 xl:grid-cols-3">
            <Panel title="Spend per unit by segment" description="Average CAD per active unit" action={<ExplainPopover def={metrics.perUnit} />}>
              {!d ? (
                <Loading label="Loading spend per unit"><BarsSkeleton /></Loading>
              ) : (
                <ul className="space-y-3">
                  {d.segments.map((s, i) => (
                    <li key={s.key} className={i === 2 ? 'border-t border-line-subtle pt-3' : undefined}>
                      <div className="flex items-baseline justify-between text-[13px]">
                        <span className="font-medium">{s.label} <span className="text-xs font-normal text-fg-3">· {s.units} units</span></span>
                        <span className="num">{formatMinor(s.perUnitCadMinor)}</span>
                      </div>
                      <div className="mt-1 h-2 rounded-full bg-muted" role="presentation">
                        <div className="h-full rounded-full bg-series-1" style={{ width: `${(s.perUnitCadMinor / maxPerUnit) * 100}%` }} />
                      </div>
                      <p className="mt-0.5 text-[11px] text-fg-3">Total {formatMinor(s.spendCadMinor)}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel className="xl:col-span-2" title="Spend trend" description="CAD per month, last 12 months" action={<ExplainPopover def={metrics.spendTotal} />}>
              <LineChart
                label="Spend trend by segment"
                data={(d?.trend ?? []).map((p) => ({ key: p.month, label: monthLabel(p.month), values: { trucks: p.values.trucks! / 100, trailers: p.values.trailers! / 100, shop: p.values.shop! / 100 } }))}
                loading={isWaiting(fleet)}
                height={250}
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
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Panel className="xl:col-span-2" title="Unit ranking" description="Highest spend first. Open a row for the unit profile." bodyClassName="h-[26rem] p-3 flex flex-col">
              <DataGrid
                ariaLabel="Unit ranking by spend"
                exportName={`unit-ranking_${f.from}_${f.to}`}
                rows={d?.ranking ?? []}
                columns={columns}
                getRowId={(r) => r.unit.id}
                loading={!d}
              />
            </Panel>
            <FuelPanel />
          </div>
        </>
      )}
      {soon && <FuelPanel />}

      <FleetMilesSplitPanel />
      <FleetMonthlyPanel />
    </Page>
  )
}

/** The per-truck report numbers side by side, one row per unit for a month. */
function FleetMonthlyPanel() {
  if (isComingSoon('fleetMonthly'))
    return (
      <Panel title="Monthly by unit">
        <ComingSoon>The monthly figures for each unit come with the trip sheets. They are not ready yet.</ComingSoon>
      </Panel>
    )
  return <FleetMonthlyTable />
}

function FleetMonthlyTable() {
  const [month, setMonth] = useState<string | null>(null)
  const q = useFleetMonthly(month)
  const navigate = useNavigate()
  const columns = useMemo(() => fleetMonthColumns(), [])
  const [exporting, setExporting] = useState(false)
  const d = q.data
  const exportWorkbook = async () => {
    if (!d) return
    setExporting(true)
    try {
      const reports = await Promise.all(d.rows.map((r) => api<UnitMonthlyReport>(`/api/units/${r.unit.id}/monthly`, { params: { month: d.month } })))
      await downloadWorkbook(`monthly-reports_${d.month}`, reports.map(reportSheet))
      toast.success(`Workbook exported`, { description: `${reports.length} sheets, one per unit, ${monthName(d.month)}.` })
    } catch (err) {
      toast.error('Export failed', { description: err instanceof Error ? err.message : undefined })
    } finally {
      setExporting(false)
    }
  }
  return (
    <Panel
      title="Monthly by unit"
      description="Approved trips, work orders, POs and Petro-Pass fuel per unit. Open a row for that unit's monthly report."
      action={
        d && (
          <div className="flex items-center gap-2">
            <MonthPicker months={d.months} value={d.month} onChange={setMonth} />
            <Button size="sm" variant="secondary" loading={exporting} onClick={() => void exportWorkbook()}>
              <FileSpreadsheet className="size-4" /> Workbook (sheet per unit)
            </Button>
          </div>
        )
      }
      bodyClassName="h-[30rem] p-3 flex flex-col"
    >
      {isFailed(q) ? (
        <LoadFailed query={q} what="monthly figures" />
      ) : (
        <DataGrid
          ariaLabel="Monthly figures by unit"
          exportName={`fleet-monthly_${d?.month ?? ''}`}
          rows={d?.rows ?? []}
          columns={columns}
          getRowId={(r) => r.unit.id}
          loading={isWaiting(q)}
          totalsLabel="Fleet"
          onOpen={(r) => void navigate({ to: '/units/$unitId', params: { unitId: r.unit.id }, search: { tab: 'monthly', month: d?.month } })}
        />
      )}
    </Panel>
  )
}

/** Fuel efficiency per truck from Samsara ECU data, worst first, against the fleet target set in Settings. */
function FuelPanel() {
  const t = useFleetTelematics()
  const navigate = useNavigate()
  const d = t.data
  const target = useFuelTargetValue()
  if (isFailed(t)) return <Panel title="Fuel efficiency"><LoadFailed query={t} what="fuel data" /></Panel>
  if (!d)
    return (
      <Panel title="Fuel efficiency" description={`Samsara ECU · worst first · target line at ${target.toFixed(1)} km/L`}>
        <Loading label="Loading fuel efficiency"><BarsSkeleton rows={5} /></Loading>
      </Panel>
    )
  if (!d.available)
    return (
      <Panel title="Fuel efficiency" action={<ExplainPopover def={metrics.fuelEfficiency} />}>
        <div className="flex items-start gap-2 rounded-lg bg-muted p-3 text-xs text-fg-2">
          <Fuel className="mt-0.5 size-4 shrink-0 text-fg-3" />
          <p>No Samsara fuel data for this selection. Trailers have no engine; for trucks, link them in Settings → Samsara and run the backfill.</p>
        </div>
      </Panel>
    )
  const units = d.units.filter((u) => u.kmPerLitre != null).sort((a, b) => a.kmPerLitre! - b.kmPerLitre!)
  const max = Math.max(d.targetKmPerLitre * 1.25, ...units.map((u) => u.kmPerLitre!))
  const below = units.filter((u) => u.kmPerLitre! < d.targetKmPerLitre).length
  const ca = d.countries.find((c) => c.country === 'CA')?.km ?? 0
  const us = d.countries.find((c) => c.country === 'US')?.km ?? 0
  const fleet = d.totals.kmPerLitre
  return (
    <Panel title="Fuel efficiency" description={`Samsara ECU · worst first · target line at ${target.toFixed(1)} km/L`} action={<ExplainPopover def={metrics.fuelEfficiency} />} bodyClassName="space-y-4">
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-muted p-2">
          <p className={cn('num text-lg font-semibold', fleet != null && fleet < d.targetKmPerLitre ? 'text-error' : 'text-approved')}>{fleet != null ? fleet.toFixed(2) : '—'}</p>
          <p className="text-[11px] text-fg-3">fleet km/L</p>
        </div>
        <div className="rounded-lg bg-muted p-2">
          <p className="num text-lg font-semibold">{d.totals.idleShare != null ? `${Math.round(d.totals.idleShare * 100)}%` : '—'}</p>
          <p className="text-[11px] text-fg-3">idle</p>
        </div>
        <div className="rounded-lg bg-muted p-2">
          <p className="num text-lg font-semibold">{ca + us ? `${Math.round((us / (ca + us)) * 100)}%` : '—'}</p>
          <p className="text-[11px] text-fg-3">km in the US</p>
        </div>
      </div>
      <p className="text-xs text-fg-2">{below} of {units.length} trucks are below target.</p>
      <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1" aria-label="km per litre by truck">
        {units.map((u) => {
          const good = u.kmPerLitre! >= d.targetKmPerLitre
          return (
            <li key={u.unit.id}>
              <button type="button" onClick={() => void navigate({ to: '/units/$unitId', params: { unitId: u.unit.id } })} className="group grid w-full grid-cols-[3.5rem_1fr_3rem] items-center gap-2 text-left text-[12px]">
                <span className="num font-medium group-hover:text-accent">{u.unit.unitNumber}</span>
                <span className="relative h-2.5 rounded-full bg-muted">
                  <span className={cn('absolute inset-y-0 left-0 rounded-full', good ? 'bg-approved' : 'bg-error')} style={{ width: `${(u.kmPerLitre! / max) * 100}%` }} />
                  <span className="absolute -inset-y-1 w-px bg-fg" style={{ left: `${(d.targetKmPerLitre / max) * 100}%` }} aria-hidden />
                </span>
                <span className={cn('num text-right', good ? 'text-fg-2' : 'text-error')}>{u.kmPerLitre!.toFixed(2)}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}
