// Add a unit, or change an existing unit's details (number, plate, VIN...). Same fields as ACTIVE TRUCKS / ACTIVE TRAILERS.
import { Plus, Save } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import type { Unit } from '@shared/types'
import { UNIT_FIELDS, type UnitField } from '@shared/unitEdit'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { useCreateUnit, useEditSetting } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { inputCls } from './ReviewField'

type Form = Record<UnitField, string> & { kind: 'truck' | 'trailer' }

const LABEL: Record<UnitField, string> = {
  unitNumber: 'Unit number',
  unitType: 'Unit type',
  plate: 'License plate',
  province: 'Province / state',
  vin: 'VIN',
  modelYear: 'Model year',
  make: 'Make',
  ownership: 'Owned / leased',
}
const PLACEHOLDER: Partial<Record<UnitField, string>> = { unitNumber: '7127 or R5030', unitType: 'reefer, chip van, tractor…', province: 'MANITOBA', make: 'Freightliner Cascadia' }

const toForm = (u: Unit | null): Form => ({
  kind: u?.kind ?? 'truck',
  unitNumber: u?.unitNumber ?? '',
  unitType: u?.unitType ?? '',
  plate: u?.plate ?? '',
  province: u?.province ?? '',
  vin: u?.vin ?? '',
  modelYear: u?.modelYear != null ? String(u.modelYear) : '',
  make: u?.make ?? '',
  ownership: u?.ownership ?? '',
})

/** `unit` null = add a new unit; open while `open` is true. */
export function UnitDetailsDialog({ open, unit, onClose, onCreated }: { open: boolean; unit: Unit | null; onClose: () => void; onCreated?: (u: Unit) => void }) {
  const [form, setForm] = useState<Form>(() => toForm(unit))
  const [saving, setSaving] = useState(false)
  const create = useCreateUnit()
  const edit = useEditSetting('units')
  const idBase = useId()
  useEffect(() => {
    if (open) setForm(toForm(unit))
  }, [open, unit])
  const set = (f: keyof Form, v: string) => setForm((x) => ({ ...x, [f]: v }))

  const submit = async () => {
    if (!unit) {
      create.mutate(form, {
        onSuccess: (u) => {
          toast.success(`Unit ${u.unitNumber} added`)
          onCreated?.(u)
          onClose()
        },
        onError: (e) => toast.error('Couldn’t add the unit', { description: e.message }),
      })
      return
    }
    // One logged edit per changed field, in order; stop at the first one the server refuses.
    const before = toForm(unit)
    const changed = UNIT_FIELDS.filter((f) => form[f].trim() !== before[f].trim())
    if (!changed.length) return onClose()
    setSaving(true)
    try {
      for (const f of changed) await edit.mutateAsync({ id: unit.id, edit: { field: f, value: form[f] } })
      toast.success(`Unit ${form.unitNumber.trim() || unit.unitNumber} saved`)
      onClose()
    } catch (e) {
      toast.error('Couldn’t save all changes', { description: (e as Error).message })
    } finally {
      setSaving(false)
    }
  }

  const field = (f: UnitField, extra?: { mono?: boolean; type?: string }) => (
    <label htmlFor={`${idBase}-${f}`} className="grid gap-1.5 text-[12px] font-medium text-fg-2">
      {LABEL[f]}
      <input
        id={`${idBase}-${f}`}
        type={extra?.type ?? 'text'}
        autoComplete="off"
        autoFocus={f === 'unitNumber'}
        className={cn(inputCls, 'border-line font-normal', extra?.mono && 'num uppercase')}
        value={form[f]}
        placeholder={PLACEHOLDER[f]}
        onChange={(e) => set(f, e.target.value)}
      />
    </label>
  )

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={unit ? `Unit ${unit.unitNumber}: details` : 'New unit'}
        description={unit ? 'Every change is logged with who made it. Changing the number keeps the unit’s history.' : 'Only the number is required; the rest can be filled in later from the Units list.'}
        className="w-[min(34rem,calc(100vw-2rem))]"
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (form.unitNumber.trim()) void submit()
          }}
        >
          {!unit && (
            <SegmentedControl label="Kind" value={form.kind} onValueChange={(v) => set('kind', v)} options={[{ value: 'truck', label: 'Truck' }, { value: 'trailer', label: 'Trailer' }]} />
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {field('unitNumber', { mono: true })}
            {field('unitType')}
            {field('plate', { mono: true })}
            {field('province')}
            <div className="sm:col-span-2">{field('vin', { mono: true })}</div>
            {field('modelYear', { type: 'number' })}
            {field('make')}
            <label htmlFor={`${idBase}-ownership`} className="grid gap-1.5 text-[12px] font-medium text-fg-2">
              {LABEL.ownership}
              <select id={`${idBase}-ownership`} className={cn(inputCls, 'border-line font-normal')} value={form.ownership} onChange={(e) => set('ownership', e.target.value)}>
                <option value="">—</option>
                <option value="owned">Owned</option>
                <option value="leased">Leased</option>
                <option value="owner_operator">Owner-operator</option>
              </select>
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!form.unitNumber.trim()} loading={create.isPending || saving}>
              {unit ? <Save className="size-4" /> : <Plus className="size-4" />} {unit ? 'Save' : 'Add unit'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
