import { cityName, placeName, unitPriceText } from '@shared/dispatch'
import { formatInt, formatMinor, formatPerMile, moneyExportValue } from '@shared/format'
import { moneyPerMile, plannedMiles } from '@shared/tripLink'
import { kmToMiles } from '@shared/units'
import type { Dispatch, LaneSummary, ReviewStatus } from '@shared/types'
import type { GridColumn } from '~/components/ops/DataGrid'
import { Money } from '~/components/ops/Money'
import { PerMile, perMileText } from '~/components/ops/PerMile'
import { UnitChip } from '~/components/ops/UnitChip'
import { cn } from '~/lib/utils'

const STATUS_TEXT: Record<ReviewStatus, string> = { approved: 'Approved', needs_review: 'In review', draft: 'In review' }
const perMileExport = (minor: number | null) => (minor == null ? null : Math.round(minor) / 100)

const sumCad = (rows: Dispatch[]) => rows.reduce((s, d) => s + (d.rate.amountCadMinor ?? 0), 0)

function Place({ city, label }: { city: string; label: string | null }) {
  return (
    <span className="min-w-0 truncate">
      <span className="text-fg">{city}</span>
      {label && <span className="text-fg-3"> · {label}</span>}
    </span>
  )
}

/** Dispatch records: one row per trip as planned. */
export function dispatchColumns(cur: 'cad' | 'orig', opts: { showCustomer: boolean }): GridColumn<Dispatch>[] {
  return [
    { id: 'number', header: 'Trip #', width: 80, value: (d) => d.number, cell: (d) => <span className="num font-medium">{d.number}</span>, pinned: true },
    { id: 'pickupOn', header: 'Pickup', width: 104, value: (d) => d.pickupOn, cell: (d) => <span className="num text-[12.5px]">{d.pickupOn}</span>, pinned: true },
    ...(opts.showCustomer ? [{ id: 'customer', header: 'Customer', width: 190, value: (d: Dispatch) => d.customer.name, cell: (d: Dispatch) => <span className="truncate font-medium">{d.customer.name}</span> }] : []),
    { id: 'origin', header: 'Origin', width: 210, value: (d) => placeName(d.origin), cell: (d) => <Place city={cityName(d.origin)} label={d.origin.label} /> },
    { id: 'destination', header: 'Destination', width: 210, value: (d) => placeName(d.destination), cell: (d) => <Place city={cityName(d.destination)} label={d.destination.label} /> },
    { id: 'port', header: 'Port of entry', width: 170, value: (d) => d.port?.name ?? null, cell: (d) => (d.port ? <span className="truncate text-[12.5px]">{d.port.name.split(' / ')[0]}</span> : <span className="text-fg-3">—</span>) },
    { id: 'unit', header: 'Unit', width: 92, value: (d) => d.unit?.unitNumber ?? null, cell: (d) => (d.unit ? <UnitChip unit={d.unit} /> : <span className="text-fg-3">—</span>) },
    { id: 'driver', header: 'Driver', width: 160, value: (d) => d.driver?.name ?? null, cell: (d) => <span className="truncate">{d.driver?.name ?? <span className="text-fg-3">—</span>}</span> },
    {
      id: 'km',
      header: 'Planned km · mi',
      width: 140,
      align: 'right',
      value: (d) => d.plannedKm,
      cell: (d) =>
        d.plannedKm == null ? (
          <span className="text-fg-3">—</span>
        ) : (
          <span className="num">
            {formatInt(d.plannedKm)} <span className="text-fg-3">· {formatInt(Math.round(kmToMiles(d.plannedKm)))}</span>
          </span>
        ),
      exportValue: (d) => d.plannedKm,
    },
    {
      id: 'pricing',
      header: 'Priced',
      width: 150,
      value: (d) => unitPriceText(d.pricing.type, d.pricing.unitPriceMinor, d.rate.currencyOriginal ?? 'CAD'),
      cell: (d) => <span className="truncate text-[12.5px] text-fg-2">{unitPriceText(d.pricing.type, d.pricing.unitPriceMinor, d.rate.currencyOriginal ?? 'CAD')}</span>,
    },
    {
      id: 'rate',
      header: cur === 'cad' ? 'Total (CAD)' : 'Total',
      width: 130,
      align: 'right',
      value: (d) => d.rate.amountCadMinor,
      cell: (d) => <Money money={d.rate} mode={cur} />,
      exportValue: (d) => moneyExportValue(d.rate, cur),
      exportFormat: '#,##0.00',
      total: cur === 'cad' ? (rows) => ({ value: sumCad(rows) / 100, display: <span className="num">{formatMinor(sumCad(rows))}</span> }) : undefined,
    },
    {
      id: 'perMile',
      header: '$/mi planned · actual',
      width: 160,
      align: 'right',
      value: (d) => moneyPerMile(d.rate, plannedMiles(d.plannedKm), cur)?.minor ?? null,
      cell: (d) => (
        <span className="inline-flex items-baseline gap-1">
          <PerMile money={d.rate} miles={plannedMiles(d.plannedKm)} mode={cur} />
          {d.actual && (
            <span className="text-[11.5px] text-fg-2" title={`Actual: ${perMileText(d.rate, d.actual.miles, cur)} over ${formatInt(d.actual.miles)} mi driven`}>
              · {perMileText(d.rate, d.actual.miles, cur).replace(' USD', '')}
            </span>
          )}
        </span>
      ),
      exportValue: (d) => {
        const v = moneyPerMile(d.rate, plannedMiles(d.plannedKm), cur)
        return v ? Math.round(v.minor) / 100 : null
      },
      exportFormat: '#,##0.00',
    },
    {
      id: 'sheet',
      header: 'Trip sheet',
      width: 110,
      value: (d) => (d.actual ? STATUS_TEXT[d.actual.reviewStatus] : null),
      cell: (d) =>
        d.actual ? (
          <span className={cn('text-[12px]', d.actual.reviewStatus === 'approved' ? 'text-approved' : 'text-review')}>{STATUS_TEXT[d.actual.reviewStatus]}</span>
        ) : (
          <span className="text-[12px] text-fg-3">Not in yet</span>
        ),
    },
    { id: 'deliveryOn', header: 'Delivery', width: 104, value: (d) => d.deliveryOn, cell: (d) => <span className="num text-[12.5px]">{d.deliveryOn ?? '—'}</span> },
  ]
}

/** One row per origin → destination (+ port) for a customer. */
export function laneColumns(): GridColumn<LaneSummary>[] {
  return [
    { id: 'origin', header: 'Origin', width: 230, value: (l) => placeName(l.origin), cell: (l) => <Place city={cityName(l.origin)} label={l.origin.label} />, pinned: true },
    { id: 'destination', header: 'Destination', width: 230, value: (l) => placeName(l.destination), cell: (l) => <Place city={cityName(l.destination)} label={l.destination.label} /> },
    { id: 'port', header: 'Port of entry', width: 170, value: (l) => l.port?.name ?? null, cell: (l) => (l.port ? <span className="truncate text-[12.5px]">{l.port.name.split(' / ')[0]}</span> : <span className="text-fg-3">—</span>) },
    { id: 'last', header: 'Last total', width: 130, align: 'right', value: (l) => l.stats.last?.amountCadMinor ?? null, cell: (l) => (l.stats.last ? <Money money={l.stats.last} mode="orig" /> : <span className="text-fg-3">—</span>), exportValue: (l) => (l.stats.last ? moneyExportValue(l.stats.last, 'orig') : null) },
    { id: 'avg', header: 'Avg rate (CAD)', width: 130, align: 'right', value: (l) => l.stats.avgCadMinor, cell: (l) => <span className="num">{formatMinor(l.stats.avgCadMinor)}</span>, exportValue: (l) => (l.stats.avgCadMinor == null ? null : l.stats.avgCadMinor / 100) },
    { id: 'perMile', header: 'Avg $/mi', width: 96, align: 'right', value: (l) => l.stats.perMileCadMinor, cell: (l) => <span className="num">{formatPerMile(l.stats.perMileCadMinor)}</span>, exportValue: (l) => perMileExport(l.stats.perMileCadMinor) },
    { id: 'actualPerMile', header: 'Actual $/mi', width: 104, align: 'right', value: (l) => l.stats.actualPerMileCadMinor, cell: (l) => <span className="num text-fg-2">{formatPerMile(l.stats.actualPerMileCadMinor)}</span>, exportValue: (l) => perMileExport(l.stats.actualPerMileCadMinor) },
    { id: 'marginPerMile', header: 'Margin $/mi', width: 108, align: 'right', value: (l) => l.stats.marginPerMileCadMinor, cell: (l) => <span className={cn('num', (l.stats.marginPerMileCadMinor ?? 0) < 0 && 'text-error')}>{formatPerMile(l.stats.marginPerMileCadMinor)}</span>, exportValue: (l) => perMileExport(l.stats.marginPerMileCadMinor) },
    { id: 'trips', header: 'Trips', width: 76, align: 'right', value: (l) => l.stats.trips, cell: (l) => <span className="num">{formatInt(l.stats.trips)}</span> },
    { id: 'lastRun', header: 'Last run', width: 104, value: (l) => l.stats.lastRunOn, cell: (l) => <span className="num text-[12.5px]">{l.stats.lastRunOn ?? '—'}</span> },
    { id: 'miles', header: 'Planned mi', width: 100, align: 'right', value: (l) => plannedMiles(l.plannedKm), cell: (l) => <span className="num">{formatInt(plannedMiles(l.plannedKm))}</span> },
  ]
}
