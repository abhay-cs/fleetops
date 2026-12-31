import { Link } from '@tanstack/react-router'
import { formatMinor } from '@shared/format'
import type { FuelCheck, FuelPurchase } from '@shared/types'
import type { GridColumn } from '~/components/ops/DataGrid'
import { Money } from '~/components/ops/Money'
import { UnitChip } from '~/components/ops/UnitChip'
import { cn } from '~/lib/utils'

export const CHECK_LABEL: Record<FuelCheck, string> = {
  matched: 'Matched',
  no_trip_line: 'Not on the envelope',
  far_from_truck: 'Truck elsewhere',
  duplicate: 'Duplicate',
  no_trip: 'Waiting for trip',
  no_unit: 'Truck not set',
}

const CHECK_TONE: Record<FuelCheck, string> = {
  matched: 'bg-approved-bg text-approved',
  no_trip_line: 'bg-review-bg text-review',
  far_from_truck: 'bg-error-bg text-error',
  duplicate: 'bg-review-bg text-review',
  no_trip: 'bg-muted text-fg-2',
  no_unit: 'bg-review-bg text-review',
}

export function FuelCheckPill({ check, detail }: { check: FuelCheck; detail?: string | null }) {
  return (
    <span title={detail ?? undefined} className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium', CHECK_TONE[check])}>
      {CHECK_LABEL[check]}
    </span>
  )
}

/** Petro-Pass transactions as they arrive in the emailed report, with how each one matched the paper. */
export function fuelColumns(cur: 'cad' | 'orig'): GridColumn<FuelPurchase>[] {
  return [
    { id: 'check', header: 'Check', width: 150, value: (p) => p.check, cell: (p) => <FuelCheckPill check={p.check} detail={p.checkDetail} />, exportValue: (p) => CHECK_LABEL[p.check], pinned: true },
    { id: 'at', header: 'Date / time', width: 140, value: (p) => p.at, cell: (p) => <span className="num text-[12.5px]">{p.at.slice(0, 16).replace('T', ' ')}</span>, exportValue: (p) => p.at.slice(0, 16).replace('T', ' ') },
    { id: 'unit', header: 'Unit', width: 90, value: (p) => p.unit?.unitNumber ?? '', cell: (p) => (p.unit ? <UnitChip unit={p.unit} /> : <span className="text-fg-3">—</span>) },
    { id: 'card', header: 'Card', width: 90, value: (p) => p.card, cell: (p) => <span className="num text-[12px] text-fg-2">{p.card}</span> },
    { id: 'station', header: 'Station', width: 200, value: (p) => `${p.station}, ${p.city} ${p.region}` },
    { id: 'product', header: 'Product', width: 84, value: (p) => p.product, cell: (p) => <span className="capitalize">{p.product === 'def' ? 'DEF' : p.product}</span> },
    { id: 'litres', header: 'Litres', width: 84, align: 'right', value: (p) => p.litres, cell: (p) => <span className="num text-[12.5px]">{p.litres.toFixed(1)}</span>, exportFormat: '#,##0.0', total: (rows) => ({ value: Math.round(rows.filter((r) => r.check !== 'duplicate').reduce((s, r) => s + r.litres, 0) * 10) / 10 }) },
    { id: 'price', header: 'Price/L', width: 84, align: 'right', value: (p) => p.unitPriceMinor, cell: (p) => <span className="num text-[12.5px]">{formatMinor(p.unitPriceMinor, p.money.currencyOriginal ?? 'CAD')}</span>, exportValue: (p) => p.unitPriceMinor / 100 },
    {
      id: 'amount',
      header: 'Amount',
      width: 120,
      align: 'right',
      value: (p) => p.money.amountCadMinor,
      cell: (p) => <Money money={p.money} mode={cur} />,
      exportValue: (p) => (p.money.amountCadMinor ?? 0) / 100,
      exportFormat: '#,##0.00',
      total: (rows) => {
        const v = rows.filter((r) => r.check !== 'duplicate').reduce((s, r) => s + (r.money.amountCadMinor ?? 0), 0)
        return { value: v / 100, display: formatMinor(v) }
      },
    },
    { id: 'trip', header: 'Trip', width: 150, value: (p) => p.tripLabel ?? '', cell: (p) => (p.tripId ? <Link to="/trips" search={{ open: p.tripId }} className="truncate text-[12.5px] text-accent hover:underline">{p.tripLabel}</Link> : <span className="text-fg-3">—</span>) },
  ]
}
