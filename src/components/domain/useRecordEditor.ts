import { toast } from 'sonner'
import type { GridEdit, PurchaseOrder, WorkOrder } from '@shared/types'
import { useEditRecord } from '~/lib/queries'

/** Best-effort optimistic patch; the server response (with FX re-conversion etc.) replaces it right after. */
function applyWo(row: WorkOrder, e: GridEdit): WorkOrder {
  switch (e.field) {
    case 'legacyNumber':
    case 'openedOn':
    case 'repairsText':
    case 'performedByText':
    case 'invoiceNumber':
    case 'safetyDue':
      return { ...row, [e.field]: e.value || null }
    case 'odometer':
      return { ...row, odometer: e.value ? Number(e.value) : null }
    default:
      return row
  }
}

function applyPo(row: PurchaseOrder, e: GridEdit): PurchaseOrder {
  switch (e.field) {
    case 'poNumber':
    case 'poDate':
    case 'description':
    case 'invoiceNumber':
    case 'category':
    case 'paymentMethod':
      return { ...row, [e.field]: e.value || null }
    case 'paymentStatus':
      return { ...row, paymentStatus: (e.value as PurchaseOrder['paymentStatus']) ?? 'unknown' }
    case 'processed':
      return { ...row, processed: e.value === 'yes' }
    default:
      return row
  }
}

const LABELS: Record<string, string> = {
  legacyNumber: 'Numbers',
  openedOn: 'Date',
  units: 'Trucks/Trailer',
  repairsText: 'Repairs done',
  performedByText: 'By',
  invoiceNumber: 'Invoice number',
  amount: 'Amount',
  currency: 'Currency',
  odometer: 'Odometer',
  safetyDue: 'Safety due',
  poNumber: 'PO #',
  poDate: 'Date',
  unit: 'Unit',
  vendor: 'Supplier',
  description: 'Description',
  category: 'Category',
  paymentMethod: 'Method',
  paymentStatus: 'Payment status',
  processed: 'Processed',
}

/**
 * Edits from grids and the review screen: optimistic, logged as a field correction server-side,
 * with an Undo action in the toast (which is itself just another logged edit).
 */
export function useRecordEditor(table: 'work-orders' | 'purchase-orders') {
  const mutation = useEditRecord<WorkOrder | PurchaseOrder>(table, (row, e) =>
    table === 'work-orders' ? applyWo(row as WorkOrder, e) : applyPo(row as PurchaseOrder, e),
  )

  const save = (id: string, field: string, value: string, previous: string, opts?: { silent?: boolean }) =>
    mutation.mutateAsync({ id, edit: { field, value } }).then(
      (saved) => {
        if (!opts?.silent)
          toast.success(`${LABELS[field] ?? field} updated`, {
            description: previous ? `Was "${previous}"` : undefined,
            action: {
              label: 'Undo',
              onClick: () => void save(id, field, previous, value, { silent: true }).then(() => toast('Change undone')),
            },
          })
        return saved
      },
      (err: unknown) => {
        toast.error(`Couldn't save ${LABELS[field] ?? field}`, { description: err instanceof Error ? err.message : undefined })
        throw err
      },
    )

  return { save, pending: mutation.isPending }
}
