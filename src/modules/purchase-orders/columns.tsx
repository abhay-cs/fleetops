import { Link } from '@tanstack/react-router'
import { Image as ImageIcon } from 'lucide-react'
import { moneyExportValue } from '@shared/format'
import type { PurchaseOrder } from '@shared/types'
import type { GridColumn } from '~/components/ops/DataGrid'
import { FlagCount } from '~/components/ops/FlagChip'
import { Money } from '~/components/ops/Money'
import { StatusPill } from '~/components/ops/StatusPill'
import { UnitChip } from '~/components/ops/UnitChip'
import { cn } from '~/lib/utils'
import { PAYMENT_METHODS, PO_CATEGORIES } from './review'

const unitText = (p: PurchaseOrder) => p.unit?.unitNumber ?? p.rawUnitText ?? ''
const vendorText = (p: PurchaseOrder) => p.vendorName ?? p.rawVendorText ?? ''
const blank = (p: PurchaseOrder) => p.poStatus === 'issued'

const PAY_TONE = { due: 'bg-review-bg text-review', paid: 'bg-approved-bg text-approved', unknown: 'bg-draft-bg text-draft' }

/** Columns follow PO_Record/Sheet1 (PO #, Date, Unit, Supplier, Description, Amount, Method, Processed); the mixed
 *  Method/Processed columns are split into payment method, payment status and processed. */
export function purchaseOrderColumns(cur: 'cad' | 'orig', ledger: 'main' | 'extras'): GridColumn<PurchaseOrder>[] {
  return [
    {
      id: 'status',
      header: 'Status',
      width: 146,
      value: (p) => (blank(p) ? 'issued' : p.reviewStatus),
      cell: (p) => (
        <span className="flex items-center gap-1.5">
          <StatusPill status={blank(p) ? 'issued' : p.reviewStatus} />
          <FlagCount count={p.openFlags} />
        </span>
      ),
      pinned: true,
    },
    {
      id: 'poNumber',
      header: ledger === 'extras' ? 'Seq #' : 'PO #',
      width: 88,
      align: 'right',
      value: (p) => p.poNumber,
      cell: (p) => (p.poNumber ? <span className="num">{p.poNumber}</span> : <span className="rounded bg-review-bg px-1 text-[11px] text-review">none</span>),
      edit: { field: 'poNumber', kind: 'text' },
      pinned: true,
    },
    { id: 'poDate', header: 'Date', width: 104, value: (p) => p.poDate, cell: (p) => <span className="num text-[12.5px]">{p.poDate ?? ''}</span>, edit: { field: 'poDate', kind: 'date' }, pinned: true },
    {
      id: 'unit',
      header: 'Unit',
      width: 108,
      value: unitText,
      cell: (p) =>
        p.unit ? <UnitChip unit={p.unit} /> : p.rawUnitText ? <span className="rounded bg-muted px-1.5 text-xs text-fg-2" title={`Charged to ${p.chargeTarget}`}>{p.rawUnitText}</span> : null,
      edit: { field: 'unit', kind: 'text', initial: unitText },
    },
    {
      id: 'vendor',
      header: 'Supplier',
      width: 190,
      value: vendorText,
      cell: (p) =>
        blank(p) ? null : (
          <span className="min-w-0 truncate" title={p.rawVendorText ? `Written: "${p.rawVendorText}"` : undefined}>
            {p.vendorName ?? <span className="text-review">{p.rawVendorText} <span className="text-[11px]">(unmatched)</span></span>}
          </span>
        ),
      edit: { field: 'vendor', kind: 'text', initial: vendorText },
    },
    { id: 'description', header: 'Description', width: 240, value: (p) => p.description, edit: { field: 'description', kind: 'text' } },
    { id: 'category', header: 'Category', width: 118, value: (p) => p.category, cell: (p) => <span className="text-xs text-fg-2 capitalize">{p.category ?? ''}</span>, edit: { field: 'category', kind: 'select', options: [...PO_CATEGORIES] } },
    {
      id: 'amount',
      header: cur === 'cad' ? 'Amount (CAD)' : 'Amount',
      width: 132,
      align: 'right',
      value: (p) => (cur === 'cad' ? p.money.amountCadMinor : p.money.amountOriginalMinor),
      cell: (p) => (blank(p) ? null : <Money money={p.money} mode={cur} />),
      edit: { field: 'amount', kind: 'money', initial: (p) => (p.money.amountOriginalMinor == null ? '' : (p.money.amountOriginalMinor / 100).toFixed(2)) },
      exportValue: (p) => moneyExportValue(p.money, cur),
    },
    { id: 'currency', header: 'Cur', width: 62, value: (p) => p.money.currencyOriginal, cell: (p) => <span className="text-xs text-fg-2">{p.money.currencyOriginal ?? ''}</span>, edit: { field: 'currency', kind: 'select', options: ['CAD', 'USD'], initial: (p) => p.money.currencyOriginal ?? '' } },
    { id: 'paymentMethod', header: 'Method', width: 112, value: (p) => p.paymentMethod, edit: { field: 'paymentMethod', kind: 'select', options: [...PAYMENT_METHODS] } },
    {
      id: 'paymentStatus',
      header: 'Paid?',
      width: 92,
      value: (p) => p.paymentStatus,
      cell: (p) => (blank(p) ? null : <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-medium', PAY_TONE[p.paymentStatus])}>{p.paymentStatus}</span>),
      edit: { field: 'paymentStatus', kind: 'select', options: ['unknown', 'due', 'paid'] },
    },
    {
      id: 'processed',
      header: 'Processed',
      width: 96,
      align: 'center',
      value: (p) => (p.processed ? 'yes' : 'no'),
      cell: (p) => (blank(p) ? null : p.processed ? <span className="text-xs text-approved">✓ yes</span> : <span className="text-xs text-fg-3">no</span>),
      edit: { field: 'processed', kind: 'select', options: ['yes', 'no'] },
    },
    { id: 'invoiceNumber', header: 'Invoice #', width: 104, value: (p) => p.invoiceNumber, cell: (p) => <span className="num text-[12.5px]">{p.invoiceNumber ?? ''}</span>, edit: { field: 'invoiceNumber', kind: 'text' } },
    {
      id: 'workOrder',
      header: 'WO',
      width: 64,
      align: 'center',
      value: (p) => (p.workOrderId ? 'WO' : ''),
      cell: (p) =>
        p.workOrderId ? (
          <Link to="/work-orders" search={(prev) => ({ ...prev, focus: p.workOrderId! })} className="text-xs text-accent hover:underline" onClick={(e) => e.stopPropagation()}>
            WO
          </Link>
        ) : null,
      hideInExport: true,
    },
    {
      id: 'photo',
      header: 'Source',
      width: 70,
      align: 'center',
      sortable: false,
      hideInExport: true,
      value: (p) => (p.documentId ? 'photo' : ''),
      cell: (p) =>
        p.documentId ? (
          <Link to="/review/$documentId" params={{ documentId: p.documentId }} className="grid size-6 place-items-center rounded hover:bg-accent-subtle hover:text-accent" aria-label="Open source photo" onClick={(e) => e.stopPropagation()}>
            <ImageIcon className="size-3.5" />
          </Link>
        ) : blank(p) ? null : (
          <span className="text-[11px] text-fg-3">Excel</span>
        ),
    },
  ]
}
