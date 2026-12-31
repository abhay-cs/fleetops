// Add a mechanic to the list: from the Mechanics page, or from a work order that names someone not on it yet.
import { Wrench } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import type { Mechanic } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { useCreateMechanic } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { inputCls } from './ReviewField'

/** Open when `initialName` is a string (possibly empty); closed when null. */
export function NewMechanicDialog({ initialName, onClose, onCreated }: { initialName: string | null; onClose: () => void; onCreated?: (m: Mechanic) => void }) {
  const [name, setName] = useState('')
  const create = useCreateMechanic()
  const id = useId()
  useEffect(() => {
    if (initialName != null) setName(initialName)
  }, [initialName])

  const submit = () =>
    create.mutate(
      { name: name.trim() },
      {
        onSuccess: (m) => {
          toast.success(`${m.name} added to the mechanic list`)
          onCreated?.(m)
          onClose()
        },
        onError: (e) => toast.error('Couldn’t add the mechanic', { description: e.message }),
      },
    )

  return (
    <Dialog open={initialName != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New mechanic" description="In-house people who do repairs. Work orders that name them as “By” stop being flagged as an unknown vendor." className="w-[min(28rem,calc(100vw-2rem))]">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim().length >= 2) submit()
          }}
        >
          <label htmlFor={id} className="grid gap-2 text-sm font-medium text-fg">
            Name
            <input id={id} autoFocus autoComplete="off" className={cn(inputCls, 'border-line font-normal')} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={name.trim().length < 2} loading={create.isPending}>
              <Wrench className="size-4" /> Add mechanic
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
