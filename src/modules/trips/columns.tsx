import { Link } from '@tanstack/react-router'
import { Check, Image as ImageIcon, Minus, X } from 'lucide-react'
import { formatMinor } from '@shared/format'
import type { FleetMonthRow, MonthlyTripRow, SamsaraCheckStatus, Trip } from '@shared/types'
import type { GridColumn } from '~/components/ops/DataGrid'
import { FlagCount } from '~/components/ops/FlagChip'
import { StatusPill } from '~/components/ops/StatusPill'
import { UnitChip } from '~/components/ops/UnitChip'
import { useFuelTargetValue } from '~/lib/queries'
import { cn } from '~/lib/utils'

// ------------------------------------------------------------------ shared cells and totals

const dollars = (minor: number | null | undefined) => (minor == null ? null : Math.round(minor) / 100)
const sumOf = <T,>(rows: T[], f: (r: T) => number | null | undefined) => rows.reduce((s, r) => s + (f(r) ?? 0), 0)
const MONEY_FMT = '#,##0.00'
const INT_FMT = '#,##0'
const DEC_FMT = '#,##0.0'

const moneyCell = (minor: number | null | undefined, muted = false) =>
  minor == null ? <span className="text-fg-3">—</span> : <span className={cn('num text-[12.5px]', muted && !minor && 'text-fg-3')}>{formatMinor(Math.round(minor))}</span>
const numCell = (n: number | null | undefined, digits = 0) =>
  n == null ? <span className="text-fg-3">—</span> : <span className="num text-[12.5px]">{n.toLocaleString('en-CA', { maximumFractionDigits: digits, minimumFractionDigits: digits })}</span>

/** Money total: shown formatted, exported as dollars. */
const moneyTotal = <T,>(f: (r: T) => number | null | undefined) => (rows: T[]) => {
  const v = sumOf(rows, f)
  return { value: dollars(v), display: formatMinor(Math.round(v)) }
}
const numTotal = <T,>(f: (r: T) => number | null | undefined, digits = 0) => (rows: T[]) => {
  const v = sumOf(rows, f)
  const r = Math.round(v * 10 ** digits) / 10 ** digits
  return { value: r, display: r.toLocaleString('en-CA', { maximumFractionDigits: digits, minimumFractionDigits: digits }) }
}
/** Ratio of two column totals (e.g. earnings ÷ miles), never an average of averages. */
const ratioTotal = <T,>(num: (r: T) => number | null | undefined, den: (r: T) => number | null | undefined, fmt: (v: number) => string, exportScale = 1) => (rows: T[]) => {
  const d = sumOf(rows, den)
  if (!d) return { value: null, display: '—' }
  const v = sumOf(rows, num) / d
  return { value: Math.round(v * exportScale * 100) / 100 / exportScale, display: fmt(v) }
}
const perMile = (minorPerMile: number) => `${formatMinor(Math.round(minorPerMile))}`
const kmL = (v: number) => v.toFixed(2)

export function SamsaraTick({ status, detail }: { status: SamsaraCheckStatus; detail?: string | null }) {
  const label = status === 'match' ? 'Matches Samsara' : status === 'mismatch' ? "Doesn't match Samsara" : 'No Samsara data'
  const Icon = status === 'match' ? Check : status === 'mismatch' ? X : Minus
  return (
    <span title={detail ? `${label}: ${detail}` : label} aria-label={label} className={cn('inline-grid size-4 place-items-center rounded-full', status === 'match' ? 'bg-approved-bg text-approved' : status === 'mismatch' ? 'bg-error-bg text-error' : 'bg-muted text-fg-3')}>
      <Icon className="size-2.5" strokeWidth={3} />
    </span>
  )
}

const dateRange = (a: string, b: string) => (a === b ? a : `${a} → ${b.slice(a.slice(0, 7) === b.slice(0, 7) ? 8 : 5)}`)

function sourceCell(documentId: string | null) {
  return documentId ? (
    <Link to="/review/$documentId" params={{ documentId }} className="grid size-6 place-items-center rounded hover:bg-accent-subtle hover:text-accent" aria-label="Open trip envelope photos" onClick={(e) => e.stopPropagation()}>
      <ImageIcon className="size-3.5" />
    </Link>
  ) : (
    <span className="text-[11px] text-fg-3">Excel</span>
  )
}

// ------------------------------------------------------------------ trips grid (one row per envelope)

/** Mirrors a row of the fleet's monthly report, plus review columns. */
export function tripColumns(): GridColumn<Trip>[] {
  return [
    {
      id: 'status',
      header: 'Status',
      width: 146,
      value: (t) => t.reviewStatus,
      cell: (t) => (
        <span className="flex items-center gap-1.5">
          <StatusPill status={t.reviewStatus} />
          <FlagCount count={t.openFlags} />
        </span>
      ),
      pinned: true,
    },
    { id: 'unit', header: 'Truck No', width: 96, value: (t) => t.unit?.unitNumber ?? t.rawUnitText, cell: (t) => (t.unit ? <UnitChip unit={t.unit} /> : <span className="num rounded bg-review-bg px-1.5 text-review">{t.rawUnitText || '—'}</span>), pinned: true },
    { id: 'dates', header: 'Date', width: 150, value: (t) => t.startDate, cell: (t) => <span className="num text-[12.5px]">{dateRange(t.startDate, t.endDate)}</span>, exportValue: (t) => `${t.startDate} – ${t.endDate}` },
    { id: 'tripNumbers', header: 'Trip No#', width: 140, value: (t) => t.tripNumbers.join(', '), cell: (t) => <span className="num truncate text-[12.5px]">{t.tripNumbers.join(', ') || '—'}</span> },
    { id: 'startKm', header: 'Start km', width: 104, align: 'right', value: (t) => t.odometerStartKm, cell: (t) => numCell(t.odometerStartKm), exportFormat: INT_FMT },
    { id: 'endKm', header: 'End km', width: 104, align: 'right', value: (t) => t.odometerEndKm, cell: (t) => numCell(t.odometerEndKm), exportFormat: INT_FMT },
    {
      id: 'km',
      header: 'T. km',
      width: 96,
      align: 'right',
      value: (t) => t.km,
      cell: (t) => (
        <span className="flex items-center justify-end gap-1.5">
          {numCell(t.km)}
          <SamsaraTick status={t.samsara.status} detail={t.samsara.detail} />
        </span>
      ),
      exportFormat: INT_FMT,
      total: numTotal((t) => (t.km != null && t.km > 0 ? t.km : 0)),
    },
    { id: 'miles', header: 'Miles', width: 88, align: 'right', value: (t) => (t.miles == null ? null : Math.round(t.miles)), cell: (t) => numCell(t.miles), exportFormat: INT_FMT, total: numTotal((t) => t.miles) },
    {
      id: 'loads',
      header: 'Loads',
      width: 96,
      value: (t) => t.loads.length,
      cell: (t) =>
        t.loads.length ? (
          <span className="text-[12.5px]" title={t.loads.map((l) => `Trip ${l.number} · ${l.customer.name}`).join('\n')}>
            {t.loads.length} linked
          </span>
        ) : t.rateMinorPerMile != null ? (
          <span className="text-[12px] text-fg-2" title="No dispatch: earnings from a rate typed at review">{moneyCell(t.rateMinorPerMile)}/mi</span>
        ) : (
          <span className="rounded bg-review-bg px-1.5 text-[11.5px] text-review">link</span>
        ),
      exportValue: (t) => t.loads.map((l) => l.number).join(', '),
    },
    { id: 'earnings', header: 'T. earning', width: 112, align: 'right', value: (t) => t.earningsCadMinor, cell: (t) => moneyCell(t.earningsCadMinor), exportValue: (t) => dollars(t.earningsCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((t) => t.earningsCadMinor) },
    { id: 'perMile', header: 'Avg/ mile', width: 84, align: 'right', value: (t) => (t.earningsCadMinor != null && t.miles ? t.earningsCadMinor / t.miles : null), cell: (t) => (t.earningsCadMinor != null && t.miles ? moneyCell(t.earningsCadMinor / t.miles) : moneyCell(null)), exportValue: (t) => (t.earningsCadMinor != null && t.miles ? dollars(t.earningsCadMinor / t.miles) : null), exportFormat: MONEY_FMT, total: ratioTotal((t) => t.earningsCadMinor, (t) => (t.earningsCadMinor == null ? 0 : t.miles), perMile, 0.01) },
    { id: 'fuelL', header: 'Fuel qty (L)', width: 100, align: 'right', value: (t) => t.totals.dieselL, cell: (t) => numCell(t.totals.dieselL, 1), exportFormat: DEC_FMT, total: numTotal((t) => t.totals.dieselL, 1) },
    { id: 'defL', header: 'DEF (L)', width: 80, align: 'right', value: (t) => t.totals.defL, cell: (t) => numCell(t.totals.defL, 1), exportFormat: DEC_FMT, total: numTotal((t) => t.totals.defL, 1) },
    { id: 'reeferL', header: 'Reefer (L)', width: 90, align: 'right', value: (t) => t.totals.reeferL, cell: (t) => numCell(t.totals.reeferL, 1), exportFormat: DEC_FMT, total: numTotal((t) => t.totals.reeferL, 1) },
    { id: 'fuelCad', header: 'Fuel charged', width: 112, align: 'right', value: (t) => t.totals.fuelCadMinor, cell: (t) => moneyCell(t.totals.fuelCadMinor || null), exportValue: (t) => dollars(t.totals.fuelCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((t) => t.totals.fuelCadMinor) },
    { id: 'tolls', header: 'Tolls', width: 90, align: 'right', value: (t) => t.totals.tollsCadMinor, cell: (t) => moneyCell(t.totals.tollsCadMinor, true), exportValue: (t) => dollars(t.totals.tollsCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((t) => t.totals.tollsCadMinor) },
    { id: 'other', header: 'Othr exp.', width: 90, align: 'right', value: (t) => t.totals.otherCadMinor, cell: (t) => moneyCell(t.totals.otherCadMinor, true), exportValue: (t) => dollars(t.totals.otherCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((t) => t.totals.otherCadMinor) },
    { id: 'driverPay', header: 'Driver pay', width: 100, align: 'right', value: (t) => t.driverPay.totalCadMinor, cell: (t) => moneyCell(t.driverPay.totalCadMinor), exportValue: (t) => dollars(t.driverPay.totalCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((t) => t.driverPay.totalCadMinor) },
    { id: 'kmPerL', header: 'Fuel km/L', width: 84, align: 'right', value: (t) => t.totals.kmPerL, cell: (t) => <KmPerL value={t.totals.kmPerL} />, exportFormat: '0.00', total: ratioTotal((t) => (t.km != null && t.km > 0 ? t.km : 0), (t) => (t.km != null && t.km > 0 ? t.totals.dieselL : 0), kmL) },
    { id: 'driver', header: "Driver's name", width: 180, value: (t) => t.drivers.map((d) => d.name).filter(Boolean).join(' + ') },
    { id: 'trailers', header: 'Trailers', width: 140, value: (t) => t.trailers.map((u) => u.unitNumber).join(', '), cell: (t) => <span className="flex gap-1 overflow-hidden">{t.trailers.map((u) => <UnitChip key={u.id} unit={u} />)}</span> },
    { id: 'source', header: 'Source', width: 64, align: 'center', sortable: false, value: (t) => (t.documentId ? 'photo' : ''), cell: (t) => sourceCell(t.documentId), hideInExport: true },
  ]
}

export function KmPerL({ value, target }: { value: number | null; target?: number }) {
  const fleetTarget = useFuelTargetValue()
  target ??= fleetTarget
  if (value == null) return <span className="text-fg-3">—</span>
  return <span className={cn('num text-[12.5px]', value < target * 0.85 ? 'text-error' : value < target ? 'text-review' : 'text-approved')}>{value.toFixed(2)}</span>
}

// ------------------------------------------------------------------ monthly report (their sheet, one unit)

/** The fleet's MONTHLY REPORT columns, in their order. Trailer reports drop earnings and add the truck. */
export function monthlyColumns(kind: 'truck' | 'trailer'): GridColumn<MonthlyTripRow>[] {
  const truck = kind === 'truck'
  const cols: (GridColumn<MonthlyTripRow> | false)[] = [
    { id: 'dates', header: 'Date', width: 150, value: (r) => r.startDate, cell: (r) => <span className="num text-[12.5px]">{dateRange(r.startDate, r.endDate)}</span>, exportValue: (r) => `${r.startDate} – ${r.endDate}`, pinned: true },
    !truck && { id: 'truck', header: 'Truck', width: 90, value: (r) => r.truck?.unitNumber ?? '', cell: (r) => (r.truck ? <UnitChip unit={r.truck} /> : null) },
    { id: 'trip', header: 'Trip No#', width: 140, value: (r) => r.tripNumbers.join(', '), cell: (r) => <span className="num truncate text-[12.5px]">{r.tripNumbers.join(', ')}</span> },
    truck && { id: 'startKm', header: 'Start km', width: 100, align: 'right', value: (r) => r.startKm, cell: (r) => numCell(r.startKm), exportFormat: INT_FMT },
    truck && { id: 'endKm', header: 'End km', width: 100, align: 'right', value: (r) => r.endKm, cell: (r) => numCell(r.endKm), exportFormat: INT_FMT },
    {
      id: 'km',
      header: 'T. km',
      width: 96,
      align: 'right',
      value: (r) => r.km,
      cell: (r) => (
        <span className="flex items-center justify-end gap-1.5">
          {numCell(r.km)}
          {truck && <SamsaraTick status={r.samsara} />}
        </span>
      ),
      exportFormat: INT_FMT,
      total: numTotal((r) => r.km),
    },
    { id: 'miles', header: 'Miles', width: 88, align: 'right', value: (r) => Math.round(r.miles), cell: (r) => numCell(r.miles), exportFormat: INT_FMT, total: numTotal((r) => r.miles) },
    truck && { id: 'earnings', header: 'T. earning', width: 112, align: 'right', value: (r) => r.earningsCadMinor, cell: (r) => moneyCell(r.earningsCadMinor), exportValue: (r) => dollars(r.earningsCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.earningsCadMinor) },
    truck && { id: 'perMile', header: 'Avg/ mile', width: 84, align: 'right', value: (r) => (r.miles ? r.earningsCadMinor / r.miles : null), cell: (r) => moneyCell(r.miles ? r.earningsCadMinor / r.miles : null), exportValue: (r) => (r.miles ? dollars(r.earningsCadMinor / r.miles) : null), exportFormat: MONEY_FMT, total: ratioTotal((r) => r.earningsCadMinor, (r) => r.miles, perMile, 0.01) },
    truck && { id: 'fuelL', header: 'Fuel qty (L)', width: 100, align: 'right', value: (r) => r.fuelL, cell: (r) => numCell(r.fuelL, 1), exportFormat: DEC_FMT, total: numTotal((r) => r.fuelL, 1) },
    truck && { id: 'defL', header: 'DEF (L)', width: 80, align: 'right', value: (r) => r.defL, cell: (r) => numCell(r.defL, 1), exportFormat: DEC_FMT, total: numTotal((r) => r.defL, 1) },
    { id: 'reeferL', header: 'Reefer (L)', width: 92, align: 'right', value: (r) => r.reeferL, cell: (r) => numCell(r.reeferL, 1), exportFormat: DEC_FMT, total: numTotal((r) => r.reeferL, 1) },
    { id: 'fuelCad', header: truck ? 'Fuel charged' : 'Reefer fuel $', width: 112, align: 'right', value: (r) => r.fuelCadMinor, cell: (r) => moneyCell(r.fuelCadMinor), exportValue: (r) => dollars(r.fuelCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.fuelCadMinor) },
    { id: 'tolls', header: 'Tolls', width: 88, align: 'right', value: (r) => r.tollsCadMinor, cell: (r) => moneyCell(r.tollsCadMinor, true), exportValue: (r) => dollars(r.tollsCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.tollsCadMinor) },
    { id: 'other', header: 'Othr exp.', width: 88, align: 'right', value: (r) => r.otherCadMinor, cell: (r) => moneyCell(r.otherCadMinor, true), exportValue: (r) => dollars(r.otherCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.otherCadMinor) },
    truck && { id: 'driverPay', header: 'Driver pay', width: 96, align: 'right', value: (r) => r.driverPayCadMinor, cell: (r) => moneyCell(r.driverPayCadMinor || null), exportValue: (r) => dollars(r.driverPayCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.driverPayCadMinor) },
    truck && { id: 'kmPerL', header: 'Fuel km/L', width: 84, align: 'right', value: (r) => (r.fuelL ? r.km / r.fuelL : null), cell: (r) => <KmPerL value={r.fuelL && r.km > 0 ? r.km / r.fuelL : null} />, exportFormat: '0.00', total: ratioTotal((r) => r.km, (r) => r.fuelL, kmL) },
    { id: 'flags', header: 'Flags', width: 64, align: 'center', value: (r) => r.openFlags, cell: (r) => <FlagCount count={r.openFlags} />, hideInExport: true },
    { id: 'source', header: 'Source', width: 64, align: 'center', sortable: false, value: (r) => (r.documentId ? 'photo' : ''), cell: (r) => sourceCell(r.documentId), hideInExport: true },
  ]
  return cols.filter((c): c is GridColumn<MonthlyTripRow> => !!c)
}

// ------------------------------------------------------------------ fleet monthly (one row per unit)

export function fleetMonthColumns(): GridColumn<FleetMonthRow>[] {
  return [
    { id: 'unit', header: 'Unit', width: 96, value: (r) => r.unit.unitNumber, cell: (r) => <UnitChip unit={r.unit} />, pinned: true },
    { id: 'kind', header: 'Kind', width: 76, value: (r) => r.unit.kind, cell: (r) => <span className="text-xs text-fg-2 capitalize">{r.unit.kind}</span> },
    { id: 'trips', header: 'Trips', width: 64, align: 'right', value: (r) => r.trips, cell: (r) => numCell(r.trips), total: numTotal((r) => r.trips) },
    { id: 'miles', header: 'Miles', width: 88, align: 'right', value: (r) => Math.round(r.miles), cell: (r) => numCell(r.miles), exportFormat: INT_FMT, total: numTotal((r) => r.miles) },
    { id: 'earnings', header: 'Earnings', width: 112, align: 'right', value: (r) => r.earningsCadMinor, cell: (r) => moneyCell(r.earningsCadMinor, true), exportValue: (r) => dollars(r.earningsCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.earningsCadMinor) },
    { id: 'perMile', header: '$/mile', width: 80, align: 'right', value: (r) => r.earningsPerMileMinor, cell: (r) => moneyCell(r.earningsPerMileMinor), exportValue: (r) => dollars(r.earningsPerMileMinor), exportFormat: MONEY_FMT, total: ratioTotal((r) => r.earningsCadMinor, (r) => (r.unit.kind === 'truck' ? r.miles : 0), perMile, 0.01) },
    { id: 'fuelCad', header: 'Fuel $', width: 104, align: 'right', value: (r) => r.fuelCadMinor, cell: (r) => moneyCell(r.fuelCadMinor, true), exportValue: (r) => dollars(r.fuelCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.fuelCadMinor) },
    { id: 'fuelPerMile', header: 'Fuel $/mi', width: 84, align: 'right', value: (r) => r.fuelPerMileMinor, cell: (r) => moneyCell(r.unit.kind === 'truck' ? r.fuelPerMileMinor : null), exportValue: (r) => dollars(r.fuelPerMileMinor), exportFormat: MONEY_FMT, total: ratioTotal((r) => (r.unit.kind === 'truck' ? r.fuelCadMinor : 0), (r) => (r.unit.kind === 'truck' ? r.miles : 0), perMile, 0.01) },
    { id: 'kmPerL', header: 'km/L', width: 70, align: 'right', value: (r) => r.kmPerL, cell: (r) => <KmPerL value={r.kmPerL} />, exportFormat: '0.00' },
    { id: 'repairs', header: 'Repairs', width: 100, align: 'right', value: (r) => r.repairsCadMinor, cell: (r) => moneyCell(r.repairsCadMinor, true), exportValue: (r) => dollars(r.repairsCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.repairsCadMinor) },
    { id: 'tollsOther', header: 'Tolls + other', width: 104, align: 'right', value: (r) => r.tollsCadMinor + r.otherCadMinor, cell: (r) => moneyCell(r.tollsCadMinor + r.otherCadMinor, true), exportValue: (r) => dollars(r.tollsCadMinor + r.otherCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.tollsCadMinor + r.otherCadMinor) },
    { id: 'cost', header: 'Total cost', width: 112, align: 'right', value: (r) => r.totalCostCadMinor, cell: (r) => <span className="font-medium">{moneyCell(r.totalCostCadMinor)}</span>, exportValue: (r) => dollars(r.totalCostCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.totalCostCadMinor) },
    { id: 'margin', header: 'Margin', width: 112, align: 'right', value: (r) => r.marginCadMinor, cell: (r) => (r.marginCadMinor == null ? <span className="text-fg-3">—</span> : <span className={cn('num text-[12.5px]', r.marginCadMinor < 0 && 'text-error')}>{formatMinor(r.marginCadMinor)}</span>), exportValue: (r) => dollars(r.marginCadMinor), exportFormat: MONEY_FMT, total: moneyTotal((r) => r.marginCadMinor) },
    { id: 'costPerKm', header: 'Cost/km', width: 80, align: 'right', value: (r) => r.costPerKmMinor, cell: (r) => moneyCell(r.costPerKmMinor), exportValue: (r) => dollars(r.costPerKmMinor), exportFormat: MONEY_FMT },
  ]
}

