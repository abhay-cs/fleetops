// Add a driver to the list: from the Drivers page, or straight from the dispatch form's driver picker.
import { UserPlus } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import type { Driver } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { useCreateDriver } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { inputCls } from './ReviewField'

/** Open when `initialName` is a string (possibly empty); closed when null. */
export function NewDriverDialog({ initialName, onClose, onCreated }: { initialName: string | null; onClose: () => void; onCreated?: (d: Driver) => void }) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const create = useCreateDriver()
  const ids = { name: useId(), phone: useId() }
  useEffect(() => {
    if (initialName != null) {
      setName(initialName)
      setPhone('')
    }
  }, [initialName])

  const submit = () =>
    create.mutate(
      { name: name.trim(), phone: phone.trim() || null },
      {
        onSuccess: (d) => {
          toast.success(`${d.name} added to the driver list`)
          onCreated?.(d)
          onClose()
        },
        onError: (e) => toast.error('Couldn’t add the driver', { description: e.message }),
      },
    )

  return (
    <Dialog open={initialName != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New driver" description="Added to the driver list for everyone. The phone number is optional and stays hidden until someone reveals it." className="w-[min(28rem,calc(100vw-2rem))]">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim().length >= 2) submit()
          }}
        >
          <label htmlFor={ids.name} className="grid gap-2 text-sm font-medium text-fg">
            Name
            <input id={ids.name} autoFocus autoComplete="off" className={cn(inputCls, 'border-line font-normal')} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label htmlFor={ids.phone} className="grid gap-2 text-sm font-medium text-fg">
            Phone (optional)
            <input id={ids.phone} type="tel" autoComplete="off" className={cn(inputCls, 'num border-line font-normal')} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="204-555-0123" />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={name.trim().length < 2} loading={create.isPending}>
              <UserPlus className="size-4" /> Add driver
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
