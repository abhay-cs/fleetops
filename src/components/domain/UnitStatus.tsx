import { useNavigate } from '@tanstack/react-router'
import { Archive, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { UnitProfile } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Textarea } from '@/registry/components/textarea/textarea'
import { useDeleteUnit, useSetUnitStatus, useTrips } from '~/lib/queries'
import { UnitDetailsDialog } from './UnitDetailsDialog'
import { inputCls } from './ReviewField'

/** Retire a unit (sold, or taken out of service) or bring it back. History stays; the number becomes reusable. */
export function UnitStatusAction({ p }: { p: UnitProfile }) {
  const u = p.unit
  const setStatus = useSetUnitStatus()
  const trips = useTrips(u.id)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<'sold' | 'inactive'>('sold')
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [note, setNote] = useState('')

  const pendingWo = p.workOrders.filter((w) => w.reviewStatus !== 'approved').length
  const pendingPo = p.purchaseOrders.filter((x) => x.poStatus === 'filled' && x.reviewStatus !== 'approved').length
  const pendingTrips = (trips.data ?? []).filter((t) => t.reviewStatus !== 'approved').length
  const pending = [pendingWo && `${pendingWo} work order${pendingWo > 1 ? 's' : ''}`, pendingPo && `${pendingPo} PO${pendingPo > 1 ? 's' : ''}`, pendingTrips && `${pendingTrips} trip${pendingTrips > 1 ? 's' : ''}`].filter(Boolean)

  if (u.status !== 'active')
    return (
      <Button
        size="sm"
        variant="secondary"
        loading={setStatus.isPending}
        onClick={() =>
          setStatus.mutate(
            { id: u.id, status: 'active' },
            { onSuccess: () => toast.success(`Unit ${u.unitNumber} is active again`), onError: (e) => toast.error('Could not reactivate', { description: e.message }) },
          )
        }
      >
        <RotateCcw className="size-4" /> Reactivate
      </Button>
    )

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <Archive className="size-4" /> Retire unit
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={`Retire unit ${u.unitNumber}?`} description="It leaves pickers, matching and the fleet lists. Its history (work orders, POs, trips, reports for the months it ran) stays, and the number can be given to a new unit.">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <p className="text-[12px] font-medium text-fg-2">Why</p>
              <SegmentedControl label="Reason" value={reason} onValueChange={(v) => setReason(v as 'sold' | 'inactive')} options={[{ value: 'sold', label: 'Sold' }, { value: 'inactive', label: 'Out of service' }]} />
              <p className="text-[11.5px] text-fg-3">{reason === 'sold' ? 'Sold or traded in.' : 'Parked, lease returned, written off, or waiting on a major repair. It can be reactivated later.'}</p>
            </div>
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-fg-2">Retired on</span>
              <input type="date" className={`${inputCls} num border-line`} value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <Textarea label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === 'sold' ? 'e.g. sold to Prairie Auctions' : 'e.g. lease returned to Ryder'} />
            {pending.length > 0 && (
              <p className="rounded-lg bg-review-bg px-3 py-2 text-[12px] text-review">
                Still waiting for review on this unit: {pending.join(', ')}. They stay in the queue and can still be approved.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button
                size="sm"
                variant="danger"
                loading={setStatus.isPending}
                onClick={() =>
                  setStatus.mutate(
                    { id: u.id, status: reason, date, note },
                    {
                      onSuccess: () => {
                        setOpen(false)
                        toast.success(`Unit ${u.unitNumber} retired`, { description: `Number ${u.unitNumber} is free to reuse.` })
                      },
                      onError: (e) => toast.error(e.message),
                    },
                  )
                }
              >
                Retire {u.unitNumber}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Change the unit's details, or delete it when it was added by mistake (only while it has no history at all). */
export function UnitEditActions({ p }: { p: UnitProfile }) {
  const u = p.unit
  const trips = useTrips(u.id)
  const remove = useDeleteUnit()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // The server checks everything (fuel, Samsara, dispatches too); this only hides the button when history is visible here.
  const hasHistory = p.workOrders.length > 0 || p.purchaseOrders.length > 0 || p.meterReadings.length > 0 || (trips.data?.length ?? 0) > 0

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
        <Pencil className="size-4" /> Edit details
      </Button>
      {!hasHistory && trips.isSuccess && (
        <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          <Trash2 className="size-4" /> Delete
        </Button>
      )}
      <UnitDetailsDialog open={editing} unit={u} onClose={() => setEditing(false)} />
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent title={`Delete unit ${u.unitNumber}?`} description="For a unit added by mistake. It has no work orders, POs or trips, so nothing is lost. A unit that has left the fleet should be retired instead.">
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button
              size="sm"
              variant="danger"
              loading={remove.isPending}
              onClick={() =>
                remove.mutate(u.id, {
                  onSuccess: () => {
                    toast.success(`Unit ${u.unitNumber} deleted`)
                    void navigate({ to: '/units' })
                  },
                  onError: (e) => {
                    setConfirming(false)
                    toast.error('Couldn’t delete', { description: e.message })
                  },
                })
              }
            >
              Delete {u.unitNumber}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
