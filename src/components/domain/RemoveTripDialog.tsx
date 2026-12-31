// Removing a trip from an order, in both the trips table and the trip panel. A trip that other orders also carry only
// comes off this order (and can be put back with Undo); a trip on no other order is deleted, so the dialog says so plainly.
import { Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { OrderDetail, OrderTrip } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { useLinkOrderTrip, useRemoveOrderTrip } from '~/lib/queries'

const orderName = (o: { number: string | null }) => (o.number ? `order ${o.number}` : 'an order with no number yet')

export function useRemoveTrip(order: OrderDetail, onRemoved: () => void): { ask: (dispatchId: string) => void; pending: boolean; dialog: ReactNode } {
  const [trip, setTrip] = useState<OrderTrip | null>(null)
  const remove = useRemoveOrderTrip()
  const link = useLinkOrderTrip()
  const close = () => setTrip(null)

  const confirm = () => {
    if (!trip) return
    const { id, number } = trip.dispatch
    const shared = trip.otherOrders.length > 0
    // mutateAsync, not mutate: the panel that asked can unmount as soon as the order reloads without the trip, and
    // mutate's own callbacks never run for an unmounted caller (so the Undo toast would never show).
    remove
      .mutateAsync({ orderId: order.id, dispatchId: id })
      .then(() => {
        close()
        onRemoved()
        if (!shared) return void toast.success(`Trip ${number} deleted`)
        // Undo puts the order back on the trip; its share goes back to "by miles" if a % had been typed.
        toast.success(`${order.number ? `Order ${order.number}` : 'This order'} taken off trip ${number}`, {
          duration: 10_000,
          action: {
            label: 'Undo',
            onClick: () => void link.mutateAsync({ orderId: order.id, tripNumber: number }).catch((err: Error) => toast.error('Could not put it back', { description: err.message })),
          },
        })
      })
      .catch((err: Error) => toast.error('Could not remove the trip', { description: err.message }))
  }

  const shared = !!trip?.otherOrders.length
  const others = trip?.otherOrders.map(orderName).join(', ') ?? ''
  const dialog = (
    <Dialog open={trip != null} onOpenChange={(o) => !o && close()}>
      <DialogContent
        title={trip ? (shared ? `Take this order off trip ${trip.dispatch.number}?` : `Delete trip ${trip.dispatch.number}?`) : ''}
        description={
          trip
            ? shared
              ? `The trip stays on ${others}, with its truck, driver and pay. Its costs go back to that order.`
              : `No other order uses this trip, so the trip itself is deleted: its truck, driver, driver pay, extra costs and edit history.`
            : undefined
        }
        className="w-[min(28rem,calc(100vw-2rem))]"
      >
        {trip && !shared && (
          <p className="text-sm text-fg">
            <b className="font-semibold">This can’t be undone.</b>
            {trip.dispatch.tripSheetIds.length > 0 && ' The trip sheet linked to it loses the link.'}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={close} autoFocus>
            Cancel
          </Button>
          <Button type="button" size="sm" variant={shared ? 'primary' : 'danger'} onClick={confirm} loading={remove.isPending}>
            {!shared && <Trash2 className="size-4" />} {shared ? 'Take it off' : 'Delete trip'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )

  return { ask: (dispatchId) => setTrip(order.trips.find((t) => t.dispatch.id === dispatchId) ?? null), pending: remove.isPending, dialog }
}
