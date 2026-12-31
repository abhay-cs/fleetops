// Dead miles on the trip forms: the empty drive to this trip's start, worked out from the truck's last drop as the form is
// filled in. "Change" corrects it (another starting place, or none). The rules are in shared/deadMiles.ts; a correction is
// sent after the trip is saved (`deadCorrection`), because it belongs to a saved trip.
import { useId, useState } from 'react'
import { placeName } from '@shared/dispatch'
import { formatInt, formatMinor, parseIsoDate } from '@shared/format'
import type { DeadMiles, DeadMilesInput, Dispatch } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { useDeadMilesPreview } from '~/lib/queries'
import { PlacePicker, usePlaces } from './PlacePicker'

/** What a person chose, for one truck: another truck starts from automatic again (the Worker does the same). */
export interface DeadChoice {
  unitId: string
  source: DeadMiles['source']
  fromId: string | null
}

/** The choice saved on a trip, for the form's draft. */
export const deadChoiceOf = (d: Dispatch): DeadChoice | null => (d.unit && d.deadMiles ? { unitId: d.unit.id, source: d.deadMiles.source, fromId: d.deadMiles.source === 'typed' ? (d.deadMiles.from?.id ?? null) : null } : null)

const effective = (c: DeadChoice | null | undefined, unitId: string | null): { source: DeadMiles['source']; fromId: string | null } => (c && c.unitId === unitId ? { source: c.source, fromId: c.source === 'typed' ? c.fromId : null } : { source: 'auto', fromId: null })

/** What to send once the trip is saved, or null when the choice is what the trip already has. */
export function deadCorrection(choice: DeadChoice | null | undefined, saved: DeadChoice | null | undefined, unitId: string | null): DeadMilesInput | null {
  if (!unitId) return null
  const now = effective(choice, unitId)
  const was = effective(saved, unitId)
  if (now.source === was.source && now.fromId === was.fromId) return null
  return now
}

const shortDay = (iso: string) => parseIsoDate(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })

/** "Regina → Saskatoon, 161 mi" (or "None"), for one-line places. */
export const deadMilesText = (m: DeadMiles) => (m.source === 'none' || !m.from ? 'None' : `${m.from.city} → ${m.to.city}, ${formatInt(m.miles)} mi`)

/** "$239.05 in fuel and driver pay", naming only what is known. */
export function deadCostText(m: Pick<DeadMiles, 'fuelCadMinor' | 'driverPayCadMinor'>): string {
  const total = (m.fuelCadMinor ?? 0) + (m.driverPayCadMinor ?? 0)
  if (m.fuelCadMinor != null && m.driverPayCadMinor != null) return `${formatMinor(total)} in fuel and driver pay`
  if (m.fuelCadMinor != null) return `${formatMinor(total)} in fuel (the driver has no rate on the Drivers page)`
  if (m.driverPayCadMinor != null) return `${formatMinor(total)} in driver pay (no recent fuel price)`
  return 'an unknown cost (no recent fuel price or driver rate)'
}

export function DeadMilesField({
  unitId,
  originId,
  destinationId,
  pickupOn,
  deliveryOn,
  driverId,
  dispatchId,
  customerId,
  choice,
  onChange,
  onPendingChange,
}: {
  unitId: string | null
  originId: string | null
  destinationId: string | null
  pickupOn: string
  deliveryOn: string | null
  driverId: string | null
  dispatchId?: string
  customerId?: string | null
  choice: DeadChoice | null | undefined
  onChange: (c: DeadChoice) => void
  onPendingChange?: (pending: boolean) => void
}) {
  const name = useId()
  const [open, setOpen] = useState(false)
  // "Somewhere else" picked, but no place yet: nothing has changed until there is one.
  const [picking, setPicking] = useState(false)
  const places = usePlaces(customerId)
  const now = effective(choice, unitId)
  const ready = !!unitId && !!originId && !!pickupOn
  const q = useDeadMilesPreview(ready ? { unit: unitId, origin: originId, destination: destinationId ?? undefined, pickup: pickupOn, delivery: deliveryOn ?? undefined, trip: dispatchId, driver: driverId ?? undefined, from: now.fromId ?? undefined } : null)
  if (!ready) return null

  const m = q.data?.deadMiles ?? null
  const mode = picking ? 'typed' : now.source
  const pick = (source: DeadMiles['source'], fromId: string | null = null) => {
    setPicking(false)
    onChange({ unitId, source, fromId })
  }
  const sameAsStart = now.source === 'typed' && now.fromId === originId

  const title =
    now.source === 'none' ? 'No dead miles before this trip' : q.isPending ? 'Working out the dead miles…' : q.isError ? 'Couldn’t work out the dead miles' : m?.from ? `Dead miles: ${m.from.city} → ${m.to.city}, ${formatInt(m.miles)} mi` : 'No dead miles to this pickup'

  const radio = (value: DeadMiles['source'], label: string, onSelect: () => void) => (
    <label className="flex w-fit cursor-pointer items-start gap-2 text-[13px]">
      <input type="radio" name={name} className="mt-0.5 accent-(--accent)" checked={mode === value} onChange={onSelect} />
      <span>{label}</span>
    </label>
  )

  return (
    <div className="rounded-control border border-dashed border-line-strong px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0" aria-live="polite">
          <p className="text-[13px] font-medium">{title}</p>
          <p className="mt-0.5 text-[12px] break-words text-fg-3">
            {now.source === 'none' ? (
              'Set by you.'
            ) : q.isError ? (
              'The trip can still be saved; they are worked out again then.'
            ) : m?.from ? (
              <>
                From {placeName(m.from)} to {placeName(m.to)}.{' '}
                {m.source === 'typed' ? 'Starting place set by you.' : m.prev ? `Last drop was trip ${m.prev.number} on ${shortDay(m.prev.endedOn)}.` : ''} About {deadCostText(m)}, counted in this trip’s margin.
                {m.estimated && ' The distance is an estimate.'}
              </>
            ) : sameAsStart ? (
              'The truck starts at this pickup.'
            ) : !q.isPending ? (
              'Its last drop is within 10 miles, it has no trip in the 14 days before, or its dates overlap another trip.'
            ) : null}
          </p>
        </div>
        <button type="button" className="shrink-0 text-[12.5px] font-medium text-accent hover:underline" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
          {open ? 'Close' : 'Change'}
        </button>
      </div>
      {open && (
        <div className="mt-2.5 grid gap-2 border-t border-line-subtle pt-2.5" role="radiogroup" aria-label="Dead miles before this trip">
          {radio('auto', 'Automatic: from the truck’s last drop', () => pick('auto'))}
          {radio('typed', 'The truck came from somewhere else', () => setPicking(true))}
          {mode === 'typed' && (
            <div className="min-w-0 pl-6">
              <PlacePicker value={now.fromId} onChange={(id) => pick('typed', id)} places={places} placeholder="Where the truck came from…" onPendingChange={onPendingChange} />
            </div>
          )}
          {radio('none', 'No dead miles', () => pick('none'))}
          <div>
            <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
