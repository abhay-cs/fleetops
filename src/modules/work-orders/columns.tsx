import { Link } from '@tanstack/react-router'
import { Image as ImageIcon } from 'lucide-react'
import type { WorkOrder } from '@shared/types'
import type { GridColumn } from '~/components/ops/DataGrid'
import { FlagCount } from '~/components/ops/FlagChip'
import { StatusPill } from '~/components/ops/StatusPill'
import { UnitChip } from '~/components/ops/UnitChip'
import { WO_TEMPLATE_LABEL } from '@shared/workOrders'

const unitsText = (w: WorkOrder) => (w.units.length ? w.units.map((u) => u.unitNumber).join(', ') : w.rawUnitText ?? '')

/** Grid layout mirrors the paper work order log (Numbers … Safety due), plus review columns. */
/** Only what the shop works with: date, unit, repairs done, by (and the parts / POs in the panel). */
export function workOrderColumns(): GridColumn<WorkOrder>[] {
  return [
    {
      id: 'status',
      header: 'Status',
      width: 146,
      value: (w) => w.reviewStatus,
      cell: (w) => (
        <span className="flex items-center gap-1.5">
          <StatusPill status={w.reviewStatus} />
          <FlagCount count={w.openFlags} />
        </span>
      ),
      exportValue: (w) => w.reviewStatus,
      pinned: true,
    },
    {
      id: 'template',
      header: 'Type',
      width: 118,
      value: (w) => WO_TEMPLATE_LABEL[w.template],
      cell: (w) => <span className={w.template === 'legacy' ? 'text-[12px] text-fg-3' : 'text-[12px]'}>{w.template === 'repair' ? 'Repair' : w.template === 'trailer_inspection' ? 'Trailer inspection' : 'Excel history'}</span>,
    },
    {
      id: 'attention',
      header: 'Needs attention',
      width: 150,
      value: (w) => w.attention.length,
      cell: (w) =>
        w.attention.length ? (
          <span className="truncate text-[12px] text-error" title={w.attention.join('\n')}>{w.attention.length} · {w.attention[0]}</span>
        ) : w.template === 'trailer_inspection' ? (
          <span className="text-[12px] text-approved">All good</span>
        ) : (
          <span className="text-fg-3">—</span>
        ),
      exportValue: (w) => w.attention.join('; ') || null,
    },
    { id: 'openedOn', header: 'Date', width: 104, value: (w) => w.openedOn, cell: (w) => <span className="num text-[12.5px]">{w.openedOn ?? '—'}</span>, edit: { field: 'openedOn', kind: 'date' }, pinned: true },
    {
      id: 'units',
      header: 'Trucks/ Trailer',
      width: 150,
      value: unitsText,
      cell: (w) =>
        w.units.length ? (
          <span className="flex gap-1 overflow-hidden">{w.units.map((u) => <UnitChip key={u.id} unit={u} />)}</span>
        ) : (
          <span className="num rounded bg-review-bg px-1.5 text-review" title="Several units or unknown unit: pick each one">
            {w.rawUnitText || '—'}
          </span>
        ),
      edit: { field: 'units', kind: 'text', initial: unitsText },
    },
    { id: 'repairsText', header: 'Repairs done', width: 280, value: (w) => w.repairsText, edit: { field: 'repairsText', kind: 'text' } },
    {
      id: 'performedByText',
      header: 'By',
      width: 170,
      value: (w) => w.performedByText,
      cell: (w) => (
        <span className="min-w-0 truncate" title={w.vendorName ? `Vendor: ${w.vendorName}` : 'In-house or unmatched'}>
          {w.performedByText ?? <span className="text-fg-3">—</span>}
          {w.vendorName && <span className="ml-1 text-[11px] text-fg-3">· {w.vendorName}</span>}
        </span>
      ),
      edit: { field: 'performedByText', kind: 'text' },
    },
    {
      id: 'photo',
      header: 'Source',
      width: 70,
      align: 'center',
      sortable: false,
      hideInExport: true,
      value: (w) => (w.documentId ? 'photo' : ''),
      cell: (w) =>
        w.documentId ? (
          <Link to="/review/$documentId" params={{ documentId: w.documentId }} className="grid size-6 place-items-center rounded hover:bg-accent-subtle hover:text-accent" aria-label="Open source photo" onClick={(e) => e.stopPropagation()}>
            <ImageIcon className="size-3.5" />
          </Link>
        ) : (
          <span className="text-[11px] text-fg-3">Excel</span>
        ),
    },
  ]
}
