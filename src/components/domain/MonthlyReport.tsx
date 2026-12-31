import { Link } from '@tanstack/react-router'
import { CheckCircle2, Download, Info } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { formatKmPerLitre, formatLitres, formatMinor, formatPerMile, parseIsoDate } from '@shared/format'
import type { MonthlyTripRow, UnitMonthlyReport } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Select } from '@/registry/components/select/select'
import { DataGrid } from '~/components/ops/DataGrid'
import { isFailed, LoadFailed, Loading, StatsSkeleton, TableSkeleton } from '~/components/ops/Loading'
import { Panel } from '~/components/ops/Page'
import { MilesSplitPanel } from './MilesSplit'
import { downloadWorkbook, type ExportCell } from '~/lib/export'
import { useFuelTargetValue, useUnitMonthly } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { monthlyColumns } from '~/modules/trips/columns'

const longMonth = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric' })
export const monthName = (ym: string) => longMonth.format(parseIsoDate(`${ym}-01`))

export function MonthPicker({ months, value, onChange }: { months: string[]; value: string; onChange: (m: string) => void }) {
  return (
    <div className="w-44 [&_label]:sr-only">
      <Select label="Month" value={value} onValueChange={onChange} options={months.map((m) => ({ value: m, label: monthName(m) }))} />
    </div>
  )
}

function Kpi({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  return (
    <div className="min-w-0 rounded-panel border border-line bg-surface p-3">
      <p className="text-[11.5px] font-medium text-fg-3">{label}</p>
      <p className={cn('num mt-0.5 truncate text-lg font-semibold', tone === 'good' && 'text-approved', tone === 'warn' && 'text-review', tone === 'bad' && 'text-error')}>{value}</p>
      {hint && <p className="truncate text-[11px] text-fg-3">{hint}</p>}
    </div>
  )
}

function Line({ label, value, strong, muted }: { label: ReactNode; value: ReactNode; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-3 py-1 text-[13px]', strong && 'border-t border-line-subtle pt-2 font-semibold')}>
      <span className={cn('text-fg-2', strong && 'text-fg')}>{label}</span>
      <span className={cn('num', muted && 'text-fg-3')}>{value}</span>
    </div>
  )
}

/** The fleet's per-unit MONTHLY REPORT, rebuilt from approved trips, work orders, POs and Petro-Pass. */
export function MonthlyReport({ unitId, month, onMonth }: { unitId: string; month: string | null; onMonth: (m: string) => void }) {
  const q = useUnitMonthly(unitId, month)
  const fuelTarget = useFuelTargetValue()
  const r = q.data
  const kind = r?.unit.kind ?? 'truck'
  const columns = useMemo(() => monthlyColumns(kind), [kind])
  if (isFailed(q)) return <LoadFailed query={q} what="monthly report" className="rounded-panel border border-line bg-surface" />
  if (!r)
    return (
      <Loading label="Loading monthly report" className="space-y-4">
        <StatsSkeleton count={6} className="md:grid-cols-6" />
        <TableSkeleton rows={6} cols={8} />
      </Loading>
    )
  const truck = kind === 'truck'
  const t = r.totals
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <MonthPicker months={r.months} value={r.month} onChange={onMonth} />
        <p className="text-xs text-fg-3">
          Approved trips only
          {r.excludedTrips > 0 && <span className="text-review"> · {r.excludedTrips} trip{r.excludedTrips > 1 ? 's' : ''} in {monthName(r.month)} still waiting for review</span>}
        </p>
        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => void exportReport(r)}>
          <Download className="size-4" /> Export monthly report
        </Button>
      </div>

      {truck ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Earnings" value={formatMinor(t.earningsCadMinor)} hint={`From linked dispatches · ${r.rows.length} trips · ${Math.round(t.miles).toLocaleString('en-CA')} mi`} />
          <Kpi label="Total cost" value={formatMinor(r.costs.totalCadMinor)} hint="Fuel, repairs, tolls, other, driver pay" />
          <Kpi label="Margin" value={formatMinor(r.marginCadMinor)} tone={r.marginCadMinor != null && r.marginCadMinor < 0 ? 'bad' : undefined} hint={t.earningsCadMinor ? `${Math.round(((r.marginCadMinor ?? 0) / t.earningsCadMinor) * 100)}% of earnings` : undefined} />
          <Kpi label="Earnings / mile" value={formatPerMile(t.earningsPerMileMinor)} hint="Total earnings ÷ total miles" />
          <Kpi label="Fuel / mile" value={formatPerMile(t.fuelPerMileMinor)} hint={`${formatMinor(t.fuelCadMinor)} fuel charged`} />
          <Kpi label="Fuel economy" value={formatKmPerLitre(t.kmPerL)} tone={t.kmPerL == null ? undefined : t.kmPerL >= fuelTarget ? 'good' : 'warn'} hint={`Target ${fuelTarget.toFixed(1)} km/L`} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Total cost" value={formatMinor(r.costs.totalCadMinor)} hint="Repairs, POs, reefer fuel, tolls" />
          <Kpi label="Repairs + POs" value={formatMinor(r.costs.repairsCadMinor)} hint={`${r.costs.workOrders} WO · ${r.costs.purchaseOrders} PO`} />
          <Kpi label="Reefer fuel" value={formatLitres(t.reeferL)} hint={formatMinor(t.fuelCadMinor)} />
          <Kpi label="Trips pulled" value={r.rows.length} hint={`${Math.round(t.km).toLocaleString('en-CA')} km behind ${new Set(r.rows.map((x) => x.truck?.unitNumber)).size} trucks`} />
        </div>
      )}

      {r.milesSplit && <MilesSplitPanel split={r.milesSplit} />}

      <div className="flex h-[26rem] min-h-0 flex-col">
        <DataGrid<MonthlyTripRow>
          ariaLabel={`Monthly report ${r.unit.unitNumber} ${monthName(r.month)}`}
          exportName={`monthly-report_${r.unit.unitNumber}_${r.month}`}
          rows={r.rows}
          columns={columns}
          getRowId={(x) => x.tripId}
          totalsLabel={truck ? 'Month' : 'Month'}
          empty={<p className="text-sm text-fg-3">No approved trips in {monthName(r.month)}.</p>}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Costs this month" description={truck ? 'What this truck cost to run' : 'Charged to this trailer'}>
          {truck && <Line label="Fuel + DEF (Petro-Pass, CAD)" value={formatMinor(r.costs.fuelCadMinor)} />}
          {!truck && <Line label="Reefer fuel (on the trips it was hooked)" value={formatMinor(r.costs.fuelCadMinor)} />}
          <Line label={`Repairs (${r.costs.workOrders} work orders, ${r.costs.purchaseOrders} POs)`} value={formatMinor(r.costs.repairsCadMinor)} />
          <Line label="Tolls, border, scales" value={formatMinor(r.costs.tollsCadMinor)} />
          <Line label="Other expenses" value={formatMinor(r.costs.otherCadMinor)} />
          {truck && <Line label="Driver pay (loads from dispatch + empty miles)" value={formatMinor(r.costs.driverPayCadMinor)} />}
          <Line label="Total" value={formatMinor(r.costs.totalCadMinor)} strong />
        </Panel>
        {r.tieOut && <TieOutPanel tie={r.tieOut} />}
        <Panel title={truck ? 'Fuel and distance' : 'How it is charged'} description={truck ? 'Paper vs Samsara' : undefined}>
          {truck ? (
            <>
              <Line label="Diesel" value={formatLitres(t.fuelL)} />
              <Line label="DEF" value={formatLitres(t.defL)} />
              <Line label="Reefer (charged to the trailers)" value={formatLitres(t.reeferL)} muted />
              <Line label="Distance on the sheets" value={`${Math.round(t.km).toLocaleString('en-CA')} km`} />
              <Line label="Distance in Samsara" value={r.samsaraKm == null ? '—' : `${Math.round(r.samsaraKm).toLocaleString('en-CA')} km`} />
              <Line label="Cost per km" value={r.costPerKmMinor == null ? '—' : formatMinor(Math.round(r.costPerKmMinor))} strong />
            </>
          ) : (
            <ul className="space-y-2 text-[13px] text-fg-2">
              <li className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0 text-fg-3" />Reefer fuel bought while this trailer was on the stops is charged here, not to the truck.</li>
              <li className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0 text-fg-3" />Expenses written for truck and trailer (e.g. 7102/R5007) are split evenly between them.</li>
              <li className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0 text-fg-3" />Cost per km uses the km of the trips it was pulled on: {r.costPerKmMinor == null ? '—' : formatMinor(Math.round(r.costPerKmMinor))}.</li>
            </ul>
          )}
        </Panel>
      </div>
    </div>
  )
}

/** Their sheet: title, trip rows, a totals row, then the summary lines (TOTAL FUEL CHARGED, TOTAL MILES …). */
export function reportSheet(r: UnitMonthlyReport) {
  const truck = r.unit.kind === 'truck'
  const cols = monthlyColumns(r.unit.kind).filter((c) => !c.hideInExport)
  const totals: ExportCell[] = cols.map((c, i) => (c.total ? c.total(r.rows).value : i === 0 ? 'TOTAL' : null))
  const d = (minor: number | null) => (minor == null ? null : Math.round(minor) / 100)
  return {
    name: `${r.unit.unitNumber}`,
    title: ['MONTHLY REPORT', `${truck ? 'Truck' : 'Trailer'} ${r.unit.unitNumber} · ${monthName(r.month)} · approved trips only`],
    columns: cols.map((c) => ({ header: c.header.toUpperCase(), width: c.width, format: c.exportFormat, value: (row: MonthlyTripRow) => (c.exportValue ? c.exportValue(row) : c.value(row)) })),
    rows: r.rows,
    totals,
    summary: (truck
      ? [
          ['TOTAL FUEL CHARGED', d(r.totals.fuelCadMinor)],
          ['TOTAL MILES', Math.round(r.totals.miles)],
          ...(r.milesSplit ? [['LOADED MILES', r.milesSplit.loaded], ['DEAD MILES BETWEEN LOADS', r.milesSplit.dead], ['OTHER EMPTY MILES', r.milesSplit.otherEmpty], ...(r.milesSplit.notLinked ? [['MILES NOT LINKED TO A LOAD', r.milesSplit.notLinked]] : [])] : []),
          ['AVG FUEL/MILE', d(r.totals.fuelPerMileMinor)],
          ['TOTAL EARNING', d(r.totals.earningsCadMinor)],
          ['AVG EARNING/MILE', d(r.totals.earningsPerMileMinor)],
          ['REPAIRS (WO + PO)', d(r.costs.repairsCadMinor)],
          ['TOTAL COST', d(r.costs.totalCadMinor)],
          ['MARGIN', d(r.marginCadMinor)],
        ]
      : [
          ['REEFER FUEL', d(r.costs.fuelCadMinor)],
          ['REPAIRS (WO + PO)', d(r.costs.repairsCadMinor)],
          ['TOLLS + OTHER', d(r.costs.tollsCadMinor + r.costs.otherCadMinor)],
          ['TOTAL COST', d(r.costs.totalCadMinor)],
        ]) as [string, ExportCell][],
  }
}

async function exportReport(r: UnitMonthlyReport) {
  await downloadWorkbook(`monthly-report_${r.unit.unitNumber}_${r.month}`, [reportSheet(r)])
}

/** Dispatch vs envelopes for the month: earnings only tie out when every trip number has a dispatch and back. */
function TieOutPanel({ tie }: { tie: NonNullable<UnitMonthlyReport['tieOut']> }) {
  const ok = !tie.numbersWithoutDispatch.length && !tie.dispatchesWithoutEnvelope.length
  return (
    <Panel title="Ties out with dispatch" description="Every trip number on an envelope has a dispatch, and every dispatch has its envelope" className="lg:col-span-2">
      {ok ? (
        <p className="flex items-center gap-2 text-[13px] text-approved">
          <CheckCircle2 className="size-4" aria-hidden /> All trips this month match their dispatches.
        </p>
      ) : (
        <ul className="space-y-1.5 text-[13px]">
          {tie.numbersWithoutDispatch.map((x) => (
            <li key={`n${x.number}`} className="flex flex-wrap items-baseline gap-x-2">
              <span className="rounded bg-review-bg px-1.5 text-[11.5px] text-review">No dispatch</span>
              <Link to="/trips" search={{ open: x.tripId, focus: x.tripId } as never} className="font-medium hover:text-accent hover:underline">
                Trip {x.number}
              </Link>
              <span className="text-fg-2">is on an envelope but was never dispatched: hauled, maybe never billed.</span>
            </li>
          ))}
          {tie.dispatchesWithoutEnvelope.map((d) => (
            <li key={d.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="rounded bg-review-bg px-1.5 text-[11.5px] text-review">No envelope</span>
              <Link to="/dispatch/$dispatchId" params={{ dispatchId: d.id }} className="font-medium hover:text-accent hover:underline">
                Trip {d.number}
              </Link>
              <span className="text-fg-2">
                {d.customer}, picked up {d.pickupOn}: the trip sheet hasn't come in.
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
