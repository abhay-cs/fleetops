// Remove a driver from the list. One added by mistake is deleted; one on dispatches or trip sheets can't be (their history
// keeps the name), so the dialog offers to make them inactive instead: off the pickers, history kept.
import { Trash2, UserX } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Driver } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { ApiError } from '~/lib/api'
import { useDeleteDriver, useEditSetting } from '~/lib/queries'

/** Open while `driver` is set. */
export function RemoveDriverDialog({ driver, onClose }: { driver: Driver | null; onClose: () => void }) {
  const remove = useDeleteDriver()
  const edit = useEditSetting('drivers')
  const [blocked, setBlocked] = useState<string | null>(null)
  useEffect(() => setBlocked(null), [driver?.id])
  const d = driver

  return (
    <Dialog open={!!d} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        // Title and description stay put while the dialog is open (Arc's dialog doesn't swap them cleanly); the answer
        // from the server shows in the body.
        title={d ? `Remove ${d.name}?` : 'Remove driver'}
        description="For a driver added by mistake or by accident twice. Someone who has left should be made inactive instead, so their trips keep their name."
        className="w-[min(28rem,calc(100vw-2rem))]"
      >
        {d && blocked ? (
          <div className="grid gap-4">
            <p className="rounded-lg bg-review-bg px-3 py-2 text-[13px] text-review">{d.name} is on dispatches or trip sheets, so they stay on the list to keep those records whole.</p>
            <p className="text-[13px] text-fg-2">
              {d.status === 'inactive' ? `${d.name} is already inactive: they no longer appear when picking a driver.` : 'Making them inactive takes them off the driver pickers for new dispatches and trips. It can be undone from the Status column.'}
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={onClose}>
                {d.status === 'inactive' ? 'Close' : 'Cancel'}
              </Button>
              {d.status !== 'inactive' && (
                <Button
                  size="sm"
                  loading={edit.isPending}
                  onClick={() =>
                    edit.mutate(
                      { id: d.id, edit: { field: 'status', value: 'inactive' } },
                      {
                        onSuccess: () => {
                          toast.success(`${d.name} is now inactive`)
                          onClose()
                        },
                        onError: (e) => toast.error(e.message),
                      },
                    )
                  }
                >
                  <UserX className="size-4" /> Make inactive
                </Button>
              )}
            </div>
          </div>
        ) : (
          d && (
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={remove.isPending}
                onClick={() =>
                  remove.mutate(d.id, {
                    onSuccess: () => {
                      toast.success(`${d.name} removed from the driver list`)
                      onClose()
                    },
                    onError: (e) => (e instanceof ApiError && e.status === 409 ? setBlocked(e.message) : toast.error('Couldn’t remove the driver', { description: e.message })),
                  })
                }
              >
                <Trash2 className="size-4" /> Remove {d.name}
              </Button>
            </div>
          )
        )}
      </DialogContent>
    </Dialog>
  )
}
