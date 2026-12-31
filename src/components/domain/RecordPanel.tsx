import { Link } from '@tanstack/react-router'
import { Ban, CheckCircle2, FilePlus2, Link2, Plus, Unlink, X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { formatMinor } from '@shared/format'
import { linesTotalMinor } from '@shared/poFromWorkOrder'
import type { DataFlag, PoLine, PurchaseOrder, WorkOrder } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { Drawer, DrawerContent } from '@/registry/components/drawer/drawer'
import { Textarea } from '@/registry/components/textarea/textarea'
import { FlagChip } from '~/components/ops/FlagChip'
import { Money } from '~/components/ops/Money'
import { PhotoViewer } from '~/components/ops/PhotoViewer'
import { StatusPill } from '~/components/ops/StatusPill'
import { UnitChip } from '~/components/ops/UnitChip'
import { useDismissFlag, useDocument, useEditPoLines, useLinkPo, usePoSuggestions, useRecordFlags, useRejectWorkOrder, useSetReviewStatus, useWorkOrderPurchaseOrders } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { CreatePosDialog } from './CreatePosDialog'

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">{label}</dt>
      <dd className="mt-0.5 truncate text-[13px] text-fg">{children ?? <span className="text-fg-3">—</span>}</dd>
    </div>
  )
}

export function FlagsList({ flags }: { flags: DataFlag[] }) {
  const dismiss = useDismissFlag()
  if (!flags.length) return <p className="text-xs text-fg-3">No open flags.</p>
  return (
    <ul className="space-y-2">
      {flags.map((f) => (
        <li key={f.id} className="flex items-start gap-2 rounded-lg border border-line-subtle p-2">
          <div className="min-w-0 flex-1 space-y-1">
            <FlagChip rule={f.rule} severity={f.severity} />
            {f.detail && <p className="text-xs text-fg-2">{f.detail}</p>}
          </div>
          <button type="button" className="rounded p-1 text-fg-3 hover:bg-muted hover:text-fg" aria-label="Dismiss flag" title="Dismiss (kept in the log)" onClick={() => dismiss.mutate(f.id)}>
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}

export function SourcePhoto({ documentId, fromWorkOrder = false }: { documentId: string | null; fromWorkOrder?: boolean }) {
  const doc = useDocument(documentId ?? '')
  if (!documentId)
    return <p className="rounded-lg bg-muted p-3 text-xs text-fg-3">{fromWorkOrder ? 'No photo. Created from the parts on a work order.' : 'No photo. Imported from Excel or entered by hand.'}</p>
  return (
    <div className="space-y-2">
      <PhotoViewer src={doc.data?.imageUrl ?? null} alt="Source photo" className="h-72" />
      <Link to="/review/$documentId" params={{ documentId }} className="text-xs text-accent hover:underline">
        Open in the review screen
      </Link>
    </div>
  )
}

/** "Work order · 7125 · 2026-07-27": the sheet's own number isn't shown (it repeats and isn't used). */
export const workOrderTitle = (wo: WorkOrder) => ['Work order', wo.units.map((u) => u.unitNumber).join(', ') || wo.rawUnitText, wo.openedOn].filter(Boolean).join(' · ')

export function WorkOrderPanel({ wo, onClose }: { wo: WorkOrder | null; onClose: () => void }) {
  const approve = useSetReviewStatus('work-orders')
  const [ordering, setOrdering] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const doc = useDocument(wo?.documentId ?? '')
  // Imported rows have no photo: their flags come straight from the record.
  const ownFlags = useRecordFlags('work_orders', wo && !wo.documentId ? wo.id : null)
  return (
    <Drawer open={!!wo} onOpenChange={(o) => !o && onClose()}>
      <DrawerContent side="right" title={wo ? workOrderTitle(wo) : 'Work order'} description={wo?.repairsText ?? undefined} className="w-[min(34rem,100vw)]">
        {wo && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={wo.reviewStatus} />
              {wo.units.map((u) => <UnitChip key={u.id} unit={u} />)}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Fact label="Date">{wo.openedOn}</Fact>
              <Fact label="Trucks/ Trailer (as written)">{wo.rawUnitText}</Fact>
              <Fact label="By">{wo.performedByText}</Fact>
              <Fact label="Vendor">{wo.vendorName ?? 'In-house'}</Fact>
            </dl>
            {wo.partsUsed && (
              <div>
                <dt className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">Parts used</dt>
                <dd className="mt-0.5 font-mono text-[12.5px] whitespace-pre-wrap text-fg">{wo.partsUsed}</dd>
              </div>
            )}
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-fg-2">Open flags</h3>
              <FlagsList flags={(wo.documentId ? doc.data?.flags : ownFlags.data) ?? []} />
            </section>
            <WorkOrderPurchaseOrders woId={wo.id} />
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-fg-2">Source</h3>
              <SourcePhoto documentId={wo.documentId} />
            </section>
            <div className="sticky bottom-0 -mx-1 flex flex-wrap gap-2 bg-surface px-1 pt-2">
              {wo.reviewStatus !== 'approved' && (
                <Button
                  size="sm"
                  loading={approve.isPending}
                  onClick={() =>
                    approve.mutate(
                      { ids: [wo.id], status: 'approved' },
                      { onSuccess: () => { toast.success('Approved'); onClose() }, onError: (e) => toast.error(e.message) },
                    )
                  }
                >
                  <CheckCircle2 className="size-4" /> Approve
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setOrdering(true)}>
                <FilePlus2 className="size-4" /> Create PO
              </Button>
              {wo.reviewStatus !== 'approved' && (
                <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setRejecting(true)}>
                  <Ban className="size-4" /> Reject
                </Button>
              )}
            </div>
          </div>
        )}
        {wo && <CreatePosDialog wo={wo} open={ordering} onOpenChange={setOrdering} />}
        {wo && <RejectWorkOrderDialog wo={wo} open={rejecting} onOpenChange={setRejecting} onRejected={onClose} />}
      </DrawerContent>
    </Drawer>
  )
}

/** A work order's POs, one per supplier. Its cost is their CAD total; a labour-only job has none and costs $0. */
function WorkOrderPurchaseOrders({ woId }: { woId: string }) {
  const pos = useWorkOrderPurchaseOrders(woId)
  const link = useLinkPo()
  const setLink = (poId: string, workOrderId: string | null, done: string) =>
    link.mutate({ poId, workOrderId }, { onSuccess: () => toast.success(done), onError: (e) => toast.error(e.message) })
  const list = pos.data ?? []
  const priced = list.filter((p) => p.money.amountCadMinor != null)
  const waiting = list.length - priced.length
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold text-fg-2">POs</h3>
      {!list.length ? (
        <p className="text-xs text-fg-3">{pos.isLoading ? 'Loading…' : 'No PO linked. A labour-only job needs none and costs $0.'}</p>
      ) : (
        <>
          <ul className="divide-y divide-line-subtle rounded-lg border border-line-subtle">
            {list.map((p) => (
              <li key={p.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[12.5px]">
                <Link to="/purchase-orders" search={(prev) => ({ ...prev, open: p.id })} className="num text-accent hover:underline">
                  PO {p.poNumber}
                </Link>
                <span className="min-w-0 flex-1 truncate">{p.vendorName ?? p.rawVendorText ?? <span className="text-review">supplier not picked</span>}</span>
                <span className="text-fg-3">{p.lines.length ? `${p.lines.length} part${p.lines.length > 1 ? 's' : ''}` : ''}</span>
                <span className="num w-24 text-right">{p.money.amountCadMinor != null ? formatMinor(p.money.amountCadMinor) : <span className="text-fg-3">bill pending</span>}</span>
                <button type="button" className="grid size-6 place-items-center rounded text-fg-3 hover:bg-muted hover:text-fg" title="Unlink this PO from the work order" aria-label={`Unlink PO ${p.poNumber}`} onClick={() => setLink(p.id, null, `PO ${p.poNumber} unlinked`)}>
                  <Unlink className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
          <p className="text-[12.5px] text-fg-2">
            Work order cost: <span className="num font-medium text-fg">{formatMinor(priced.reduce((s, p) => s + p.money.amountCadMinor!, 0))}</span> CAD
            {waiting > 0 && <span className="text-fg-3"> · {waiting} PO{waiting > 1 ? 's' : ''} waiting for the bill</span>}
          </p>
        </>
      )}
      <SuggestedPos woId={woId} onLink={(poId, n) => setLink(poId, woId, `PO ${n} linked to this work order`)} />
    </section>
  )
}

/** POs already in the book that may be this job's (same unit, near date, same shop, part number). A person links them. */
function SuggestedPos({ woId, onLink }: { woId: string; onLink: (poId: string, poNumber: string | null) => void }) {
  const sug = usePoSuggestions(woId)
  const list = sug.data ?? []
  if (!list.length) return null
  return (
    <div className="space-y-1.5 pt-1">
      <h4 className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">Maybe these POs (same unit, near the date)</h4>
      <ul className="divide-y divide-line-subtle rounded-lg border border-dashed border-line">
        {list.map(({ po, reasons }) => (
          <li key={po.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[12.5px]">
            <Link to="/purchase-orders" search={(prev) => ({ ...prev, open: po.id })} className="num text-accent hover:underline">
              PO {po.poNumber}
            </Link>
            <span className="min-w-0 flex-1 truncate">
              {po.vendorName ?? po.rawVendorText ?? '—'} <span className="text-fg-3">· {po.poDate} · {reasons.join(', ')}</span>
            </span>
            <span className="num w-20 text-right">{po.money.amountCadMinor != null ? formatMinor(po.money.amountCadMinor) : '—'}</span>
            <Button size="sm" variant="secondary" onClick={() => onLink(po.id, po.poNumber)}>
              <Link2 className="size-3.5" /> Link
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Reject a work order (a duplicate or a junk row). It stays for the record but leaves the grid; Undo restores it. */
function RejectWorkOrderDialog({ wo, open, onOpenChange, onRejected }: { wo: WorkOrder; open: boolean; onOpenChange: (o: boolean) => void; onRejected: () => void }) {
  const reject = useRejectWorkOrder()
  const [reason, setReason] = useState('')
  useEffect(() => {
    if (open) setReason('')
  }, [open])
  const submit = () =>
    reject.mutate(
      { id: wo.id, reason: reason.trim() },
      {
        onSuccess: () => {
          onOpenChange(false)
          onRejected()
          toast.success('Work order rejected', {
            description: 'Kept for the record, out of the grid and the numbers.',
            duration: 10_000, // long enough to reach Undo
            action: { label: 'Undo', onClick: () => reject.mutate({ id: wo.id, reason: null }, { onError: (e) => toast.error(e.message) }) },
          })
        },
        onError: (e) => toast.error(e.message),
      },
    )
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Reject this work order?" description="Use it for duplicates and rows that aren't real jobs. It's kept for the record and the reason is logged.">
        <div className="space-y-3">
          <Textarea label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. duplicate of #6" autoFocus />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!reason.trim()} loading={reject.isPending} onClick={submit}>
              Reject
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

type LineDraft = { partNumber: string; description: string; quantity: string; price: string }

const toDraft = (l: PoLine): LineDraft => ({ partNumber: l.partNumber ?? '', description: l.description ?? '', quantity: String(l.quantity), price: l.unitPriceMinor == null ? '' : (l.unitPriceMinor / 100).toFixed(2) })

/** "206.00" / "$1,204.5" → cents; '' → null; anything else → undefined (invalid). */
function priceMinor(v: string): number | null | undefined {
  const t = v.replace(/[$,\s]/g, '')
  if (!t) return null
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined
  const [whole, frac = ''] = t.split('.')
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'))
}

/** A PO's part lines: part number, qty, price per unit from the invoice. The PO amount stays the invoice total. */
function PoLines({ po }: { po: PurchaseOrder }) {
  const save = useEditPoLines()
  const locked = po.reviewStatus === 'approved'
  const [rows, setRows] = useState<LineDraft[]>(() => po.lines.map(toDraft))
  useEffect(() => setRows(po.lines.map(toDraft)), [po.id, po.lines])
  const cur = po.money.currencyOriginal ?? 'CAD'
  const parsed = rows.map((r) => ({ partNumber: r.partNumber.trim() || null, description: r.description.trim() || null, quantity: Number(r.quantity), unitPriceMinor: priceMinor(r.price) }))
  const invalid = parsed.some((l) => l.unitPriceMinor === undefined || !(l.quantity > 0))
  const total = invalid ? null : linesTotalMinor(parsed as { quantity: number; unitPriceMinor: number | null }[])
  const dirty = JSON.stringify(rows) !== JSON.stringify(po.lines.map(toDraft))
  const set = (i: number, patch: Partial<LineDraft>) => setRows((x) => x.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const cell = 'h-7 w-full rounded-md border border-line bg-surface px-1.5 text-[12.5px] outline-none focus:border-accent disabled:border-transparent disabled:bg-transparent'

  if (!po.lines.length && locked) return null
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold text-fg-2">Parts</h3>
      {rows.length === 0 && <p className="text-xs text-fg-3">No part lines. Imported history has none; add them if you want the detail.</p>}
      {rows.length > 0 && (
        <table className="w-full border-separate border-spacing-y-1 text-left text-[12.5px]">
          <thead>
            <tr className="text-[11px] tracking-wide text-fg-3 uppercase">
              <th className="w-28 font-medium">Part #</th>
              <th className="font-medium">What it is</th>
              <th className="w-12 font-medium">Qty</th>
              <th className="w-24 text-right font-medium">Price ({cur})</th>
              {!locked && <th className="w-6" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="pr-1"><input disabled={locked} className={cn(cell, 'font-mono')} value={r.partNumber} onChange={(e) => set(i, { partNumber: e.target.value })} aria-label={`Line ${i + 1} part number`} /></td>
                <td className="pr-1"><input disabled={locked} className={cell} value={r.description} onChange={(e) => set(i, { description: e.target.value })} aria-label={`Line ${i + 1} description`} /></td>
                <td className="pr-1"><input disabled={locked} className={cn(cell, 'text-right')} value={r.quantity} onChange={(e) => set(i, { quantity: e.target.value })} aria-label={`Line ${i + 1} quantity`} /></td>
                <td className="pr-1"><input disabled={locked} className={cn(cell, 'text-right', parsed[i]!.unitPriceMinor === undefined && 'border-error')} value={r.price} placeholder="—" onChange={(e) => set(i, { price: e.target.value })} aria-label={`Line ${i + 1} price per unit`} /></td>
                {!locked && (
                  <td>
                    <button type="button" className="grid size-6 place-items-center rounded text-fg-3 hover:bg-muted hover:text-fg" aria-label={`Remove line ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                      <X className="size-3" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        {!locked && (
          <button type="button" onClick={() => setRows((x) => [...x, { partNumber: '', description: '', quantity: '1', price: '' }])} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-accent hover:bg-accent-subtle">
            <Plus className="size-3.5" /> Add line
          </button>
        )}
        {total != null && (
          <span className="text-fg-2">
            Lines add up to <span className="num text-fg">{formatMinor(total, cur)}</span>
            {po.money.amountOriginalMinor != null && po.money.amountOriginalMinor !== total && (
              <span className="text-fg-3"> · invoice says {formatMinor(po.money.amountOriginalMinor, cur)} (tax and fees are usually the difference)</span>
            )}
          </span>
        )}
        {!locked && dirty && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={invalid}
            loading={save.isPending}
            onClick={() =>
              save.mutate(
                { id: po.id, lines: parsed.map((l) => ({ ...l, unitPriceMinor: l.unitPriceMinor ?? null })) },
                { onSuccess: () => toast.success('Parts saved'), onError: (e) => toast.error(e.message) },
              )
            }
          >
            Save parts
          </Button>
        )}
      </div>
    </section>
  )
}

export function PurchaseOrderPanel({ po, cur, onClose }: { po: PurchaseOrder | null; cur: 'cad' | 'orig'; onClose: () => void }) {
  const approve = useSetReviewStatus('purchase-orders')
  const doc = useDocument(po?.documentId ?? '')
  return (
    <Drawer open={!!po} onOpenChange={(o) => !o && onClose()}>
      <DrawerContent side="right" title={po ? `${po.ledger === 'extras' ? 'Extras #' : 'PO '}${po.poNumber ?? '(no number)'}` : 'Purchase order'} description={po?.description ?? undefined} className="w-[min(34rem,100vw)]">
        {po && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={po.poStatus === 'issued' ? 'issued' : po.reviewStatus} />
              {po.unit && <UnitChip unit={po.unit} />}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Fact label="Date">{po.poDate}</Fact>
              <Fact label="Charged to">{po.chargeTarget === 'unit' ? po.unit?.unitNumber ?? po.rawUnitText : `${po.chargeTarget} (“${po.rawUnitText}”)`}</Fact>
              <Fact label="Supplier (as written)">{po.rawVendorText}</Fact>
              <Fact label="Vendor">{po.vendorName ?? <span className="text-review">Unmatched</span>}</Fact>
              <Fact label="Category">{po.category}</Fact>
              <Fact label="Invoice">{po.invoiceNumber}</Fact>
              <Fact label="Amount"><Money money={po.money} mode={cur} /></Fact>
              <Fact label="Method / status">{[po.paymentMethod, po.paymentStatus].filter(Boolean).join(' · ')}</Fact>
            </dl>
            {po.workOrderId && (
              <p className="text-[12.5px] text-fg-2">
                For{' '}
                <Link to="/work-orders" search={(prev) => ({ ...prev, focus: po.workOrderId! })} className="text-accent hover:underline">
                  this work order
                </Link>
              </p>
            )}
            <PoLines po={po} />
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-fg-2">Open flags</h3>
              <FlagsList flags={doc.data?.flags ?? []} />
            </section>
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-fg-2">Source</h3>
              <SourcePhoto documentId={po.documentId} fromWorkOrder={!!po.workOrderId} />
            </section>
            {po.reviewStatus !== 'approved' && (
              <Button
                size="sm"
                loading={approve.isPending}
                onClick={() =>
                  approve.mutate({ ids: [po.id], status: 'approved' }, { onSuccess: () => { toast.success('Approved'); onClose() }, onError: (e) => toast.error(e.message) })
                }
              >
                <CheckCircle2 className="size-4" /> Approve
              </Button>
            )}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  )
}
