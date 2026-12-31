import { Plus, X } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { groupBySupplier, type PartChoice, partsFromWorkOrder } from '@shared/poFromWorkOrder'
import type { WorkOrder } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Checkbox } from '@/registry/components/checkbox/checkbox'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { useCreatePosFromWo, useVendors } from '~/lib/queries'
import { cn } from '~/lib/utils'

const cellCls = 'h-8 w-full rounded-[0.6rem] border border-line bg-surface px-2 text-[12.5px] outline-none focus:border-accent'

const blankRow = (vendor = ''): PartChoice => ({ include: true, vendor, partNumber: '', description: '', quantity: 1 })

/**
 * The parts written on a work order → one PO per supplier. Parts are read from the repair lines (or "part no" in the
 * text); the office ticks what to order and picks a supplier per part. Price and invoice come later, with the bill.
 */
export function CreatePosDialog({ wo, open, onOpenChange }: { wo: WorkOrder; open: boolean; onOpenChange: (open: boolean) => void }) {
  const vendors = useVendors()
  const create = useCreatePosFromWo()
  const listId = useId()
  const [rows, setRows] = useState<PartChoice[]>([])
  const [allVendor, setAllVendor] = useState('')

  useEffect(() => {
    if (!open) return
    const found = partsFromWorkOrder(wo)
    setRows(found.length ? found.map((p) => ({ include: true, vendor: '', partNumber: p.partNumber ?? '', description: p.description ?? p.task ?? '', quantity: p.quantity })) : [blankRow()])
    setAllVendor('')
  }, [open, wo])

  const groups = useMemo(() => groupBySupplier(rows), [rows])
  const set = (i: number, patch: Partial<PartChoice>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  const submit = () =>
    create.mutate(
      { woId: wo.id, groups },
      {
        onSuccess: (pos) => {
          toast.success(pos.length === 1 ? `PO ${pos[0]!.poNumber} created` : `${pos.length} POs created: ${pos.map((p) => p.poNumber).join(', ')}`, {
            description: 'Linked to this work order. Add the price and invoice when the bill comes in.',
          })
          onOpenChange(false)
        },
        onError: (e) => toast.error(e.message),
      },
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Create PO" description="Each supplier becomes its own PO, linked to this work order." style={{ width: 'min(46rem, calc(100vw - 2rem))' }}>
        <div className="space-y-4">
          <datalist id={listId}>
            {(vendors.data ?? []).map((v) => (
              <option key={v.id} value={v.canonicalName} />
            ))}
          </datalist>

          <label className="flex items-center gap-2 text-[12.5px] text-fg-2">
            <span className="shrink-0">Same supplier for every part:</span>
            <input
              className={cn(cellCls, 'max-w-60')}
              list={listId}
              value={allVendor}
              placeholder="e.g. Summit"
              onChange={(e) => {
                setAllVendor(e.target.value)
                setRows((r) => r.map((x) => ({ ...x, vendor: e.target.value })))
              }}
            />
          </label>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[38rem] border-separate border-spacing-y-1 text-left">
              <thead>
                <tr className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">
                  <th className="w-8" />
                  <th className="w-36 font-medium">Part #</th>
                  <th className="font-medium">What it is</th>
                  <th className="w-16 font-medium">Qty</th>
                  <th className="w-44 font-medium">Supplier</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={cn(!r.include && 'opacity-50')}>
                    <td>
                      <Checkbox checked={r.include} onCheckedChange={(c) => set(i, { include: c === true })} aria-label={`Order part ${i + 1}`} />
                    </td>
                    <td className="pr-1.5">
                      <input className={cn(cellCls, 'font-mono')} value={r.partNumber ?? ''} onChange={(e) => set(i, { partNumber: e.target.value })} aria-label={`Part ${i + 1} number`} />
                    </td>
                    <td className="pr-1.5">
                      <input className={cellCls} value={r.description ?? ''} onChange={(e) => set(i, { description: e.target.value })} aria-label={`Part ${i + 1} description`} />
                    </td>
                    <td className="pr-1.5">
                      <input className={cn(cellCls, 'text-right')} type="number" min={1} step="any" value={r.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} aria-label={`Part ${i + 1} quantity`} />
                    </td>
                    <td className="pr-1.5">
                      <input className={cellCls} list={listId} value={r.vendor} placeholder="Not picked yet" onChange={(e) => set(i, { vendor: e.target.value })} aria-label={`Part ${i + 1} supplier`} />
                    </td>
                    <td>
                      <button type="button" className="grid size-7 place-items-center rounded text-fg-3 hover:bg-muted hover:text-fg" aria-label={`Remove part ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                        <X className="size-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" onClick={() => setRows((r) => [...r, blankRow(allVendor)])} className="mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-subtle">
              <Plus className="size-3.5" /> Add part
            </button>
          </div>

          <section className="rounded-lg bg-muted p-3">
            <h3 className="text-xs font-semibold text-fg-2">{groups.length ? `This makes ${groups.length} PO${groups.length > 1 ? 's' : ''}` : 'Nothing to order yet'}</h3>
            <ul className="mt-1.5 space-y-1 text-[12.5px] text-fg">
              {groups.map((g, i) => (
                <li key={i}>
                  <span className="font-medium">{g.vendor || <span className="text-review">Supplier not picked yet</span>}</span>
                  <span className="text-fg-3"> · {g.lines.length} part{g.lines.length > 1 ? 's' : ''}: </span>
                  <span className="text-fg-2">{g.lines.map((l) => [l.quantity > 1 ? `${l.quantity}×` : '', l.partNumber || l.description].filter(Boolean).join(' ')).join(', ')}</span>
                </li>
              ))}
            </ul>
          </section>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!groups.length} loading={create.isPending} onClick={submit}>
              {groups.length > 1 ? `Create ${groups.length} POs` : 'Create PO'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
