import { useNavigate } from '@tanstack/react-router'
import { Plus, Radio, Save, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { formatKm, formatLitres, formatMiles, formatMinor } from '@shared/format'
import type { DataFlag, DocumentDetail, ExpenseCategory, FuelKind, StopMark, Trip, TripEdit } from '@shared/types'
import { kmToMiles, toLitres, type VolumeUnit } from '@shared/units'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { Textarea } from '@/registry/components/textarea/textarea'
import { ConfidenceMark, confidenceTone } from '~/components/ops/ConfidenceMark'
import { FlagChip } from '~/components/ops/FlagChip'
import { Money } from '~/components/ops/Money'
import { Kbd } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { useDrivers, useEditTrip, useFillTripOdometer, useLoadSuggestions, useRejectDocument, useSetReviewStatus, useUnitOptions } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { TripDriverPay } from './TripDriverPay'
import { SamsaraTick } from '~/modules/trips/columns'
import { inputCls } from './ReviewField'
import { MARK_LABEL } from './TripPanel'
import { chosenRevenue, LoadPicker, loadRows } from './TripLoads'

// ------------------------------------------------------------------ draft model (strings while editing)

type HeaderKey = 'tripNumbers' | 'unit' | 'startDate' | 'endDate' | 'odometerStartKm' | 'odometerEndKm' | 'personalKm' | 'rateMinorPerMile'
interface DriverDraft { name: string }
interface FuelDraft { id?: string; kind: FuelKind; date: string; station: string; city: string; region: string; qty: string; qtyUnit: VolumeUnit }
interface StopDraft { id?: string; date: string; city: string; region: string; customer: string; rawTrailerText: string; marks: StopMark[] }
interface ExpenseDraft { id?: string; date: string; rawUnitText: string; description: string; category: ExpenseCategory; cadWritten: string; usdWritten: string; location: string }
interface LayoverDraft { id?: string; from: string; to: string; location: string }
/** `loads`: the dispatch ids ticked as carried on this envelope. */
interface Draft { header: Record<HeaderKey, string>; drivers: DriverDraft[]; fuel: FuelDraft[]; stops: StopDraft[]; expenses: ExpenseDraft[]; layovers: LayoverDraft[]; loads: string[] }

const dollars = (minor: number | null) => (minor == null ? '' : (minor / 100).toFixed(2))
const num = (s: string) => {
  const n = Number(s.replace(/[,\s$]/g, ''))
  return s.trim() && Number.isFinite(n) ? n : null
}

function fromTrip(t: Trip): Draft {
  return {
    header: {
      tripNumbers: t.tripNumbers.join(', '),
      unit: t.unit?.unitNumber ?? t.rawUnitText,
      startDate: t.startDate,
      endDate: t.endDate,
      odometerStartKm: t.odometerStartKm == null ? '' : String(t.odometerStartKm),
      odometerEndKm: t.odometerEndKm == null ? '' : String(t.odometerEndKm),
      personalKm: String(t.personalKm),
      rateMinorPerMile: dollars(t.rateMinorPerMile),
    },
    drivers: t.drivers.length ? t.drivers.map((x) => ({ name: x.name })) : [{ name: '' }],
    fuel: t.fuel.map((f) => ({ id: f.id, kind: f.kind, date: f.date, station: f.station, city: f.city, region: f.region, qty: String(f.qty), qtyUnit: f.qtyUnit })),
    stops: t.stops.map((s) => ({ id: s.id, date: s.date, city: s.city, region: s.region, customer: s.customer, rawTrailerText: s.trailer?.unitNumber ?? s.rawTrailerText, marks: s.marks })),
    expenses: t.expenses.map((e) => ({ id: e.id, date: e.date, rawUnitText: e.rawUnitText, description: e.description, category: e.category, cadWritten: dollars(e.cadWrittenMinor), usdWritten: dollars(e.usdWrittenMinor), location: e.location })),
    layovers: t.layovers.map((l) => ({ ...l })),
    loads: t.loads.map((l) => l.dispatchId),
  }
}

const HEADER_ORDER: HeaderKey[] = ['tripNumbers', 'unit', 'startDate', 'endDate', 'odometerStartKm', 'odometerEndKm', 'personalKm', 'rateMinorPerMile']
const SECTIONS = ['drivers', 'fuel', 'stops', 'expenses', 'layovers', 'loads'] as const
const MAX_DRIVERS = 2

function toLines(d: Draft, section: (typeof SECTIONS)[number]): unknown[] {
  switch (section) {
    case 'drivers':
      return d.drivers.filter((x) => x.name.trim())
    case 'fuel':
      return d.fuel
    case 'stops':
      return d.stops
    case 'expenses':
      return d.expenses.map((e) => ({ ...e, cadWrittenMinor: e.cadWritten, usdWrittenMinor: e.usdWritten }))
    case 'layovers':
      return d.layovers
    case 'loads':
      return d.loads
  }
}

// ------------------------------------------------------------------ small building blocks

function Field({ label, children, confidence, flags, wide }: { label: string; children: ReactNode; confidence?: number; flags?: DataFlag[]; wide?: boolean }) {
  return (
    <label className={cn('block min-w-0 space-y-1', wide && 'sm:col-span-2')}>
      <span className="flex items-center gap-2 text-[12px] font-medium text-fg-2">
        {label}
        <ConfidenceMark confidence={confidence ?? null} className="ml-auto" />
      </span>
      {children}
      {flags?.map((f) => (
        <span key={f.id} className="block space-y-0.5">
          <FlagChip rule={f.rule} severity={f.severity} />
          {f.detail && <span className="block text-[11.5px] leading-snug text-fg-2">{f.detail}</span>}
        </span>
      ))}
    </label>
  )
}

function Legend({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <legend className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">{children}</legend>
      {action && <span className="ml-auto">{action}</span>}
    </div>
  )
}

const cellCls = 'h-8 w-full rounded-[0.6rem] border border-line bg-surface px-2 text-[12.5px] outline-none focus:border-accent'
const lowCls = 'border-review'
const errCls = 'border-error'

function AddRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-accent hover:bg-accent-subtle">
      <Plus className="size-3" /> {label}
    </button>
  )
}

function RemoveRow({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-error-bg hover:text-error">
      <Trash2 className="size-3.5" />
    </button>
  )
}

/** "Read as R700y": shown when the value in the field (the best match from your lists) differs from the paper. */
function ReadAs({ read, current, label }: { read: string | null | undefined; current: string; label?: string }) {
  if (!read || read.trim().toLowerCase() === current.trim().toLowerCase()) return null
  return (
    <p className="mt-0.5 text-[11px] text-fg-3">
      {label ? `${label}: ` : ''}paper says <span className="font-medium text-fg-2">“{read}”</span>
      {current ? ' · best match from your list' : ''}
    </p>
  )
}

function LineFlags({ flags }: { flags: DataFlag[] }) {
  if (!flags.length) return null
  return (
    <div className="col-span-full space-y-1 pb-1">
      {flags.map((f) => (
        <p key={f.id} className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-fg-2">
          <FlagChip rule={f.rule} severity={f.severity} />
          {f.detail}
        </p>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ the form

/** Trip envelope review: header, drivers, the loads it carried (from dispatch), fill-ups, stops with trailers, expenses, layovers. */
export function TripReviewForm({ doc, trip }: { doc: DocumentDetail; trip: Trip }) {
  const navigate = useNavigate()
  const { cur } = useGlobalFilters()
  const edit = useEditTrip()
  const fillOdo = useFillTripOdometer()
  const setStatus = useSetReviewStatus('trips')
  const reject = useRejectDocument()
  const units = useUnitOptions()
  const drivers = useDrivers()

  const initial = useMemo(() => fromTrip(trip), [trip])
  const [d, setD] = useState<Draft>(initial)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  // Follow the server (after a save, or a change made elsewhere) only while nothing is unsaved here; a refetch must
  // never wipe what the reviewer is typing.
  const shown = useRef(initial)
  useEffect(() => {
    setD((cur) => (JSON.stringify(cur) === JSON.stringify(shown.current) ? initial : cur))
    shown.current = initial
  }, [initial])

  const conf = doc.tripConfidence ?? {}
  const read = doc.tripRead ?? {}
  /** Tone + tooltip for any read cell ("fuel.2.qty"): amber below 70 %, red below 40 %, and what the paper said. */
  const cc = (key: string, current?: string) => {
    const c = conf[key]
    const r = read[key]
    const differs = r != null && current != null && r.trim().toLowerCase() !== current.trim().toLowerCase()
    return {
      className: confidenceTone(c),
      title: c == null ? undefined : `Confidence ${Math.round(c * 100)}%${differs ? ` · paper says "${r}"` : ''}`,
    }
  }
  /** Lowest confidence across one line's cells, shown at the end of the line. */
  const rowConf = (prefix: string) => {
    const vals = Object.entries(conf).filter(([k]) => k.startsWith(prefix)).map(([, v]) => v)
    return vals.length ? Math.min(...vals) : null
  }
  const flagsFor = (field: string) => doc.flags.filter((f) => f.field === field)
  const lineFlags = (prefix: string) => doc.flags.filter((f) => f.field?.startsWith(prefix))
  // The duplicate banner above the form already shows that flag.
  const recordFlags = doc.flags.filter((f) => !f.field && f.rule !== 'possible_duplicate')
  const approved = trip.reviewStatus === 'approved'

  const setH = (k: HeaderKey, v: string) => setD((x) => ({ ...x, header: { ...x.header, [k]: v } }))
  const dirtyHeader = HEADER_ORDER.filter((k) => d.header[k] !== initial.header[k])
  const dirtySections = SECTIONS.filter((s) => JSON.stringify(d[s]) !== JSON.stringify(initial[s]))
  const dirtyCount = dirtyHeader.length + dirtySections.length

  // Live preview, the same arithmetic the server does: km from the odometers, miles, earnings, pay.
  const km = num(d.header.odometerEndKm) != null && num(d.header.odometerStartKm) != null ? num(d.header.odometerEndKm)! - num(d.header.odometerStartKm)! : null
  const miles = km == null ? null : kmToMiles(Math.max(0, km - (num(d.header.personalKm) ?? 0)))
  const rate = num(d.header.rateMinorPerMile)
  // Earnings come from the ticked dispatches; a typed rate × miles only when there is no dispatch.
  const suggestions = useLoadSuggestions(approved ? null : trip.id)
  const rows = useMemo(() => loadRows(trip.loads, suggestions.data), [trip.loads, suggestions.data])
  const earnings = d.loads.length ? chosenRevenue(rows, d.loads) : rate != null && miles != null ? Math.round(rate * 100 * miles) : null
  const [rateOpen, setRateOpen] = useState(false)
  // An envelope nobody has linked yet: tick the dispatches whose trip number is on it, ready to confirm.
  const preselected = useRef(false)
  useEffect(() => {
    if (preselected.current || approved || trip.loads.length || !suggestions.data) return
    preselected.current = true
    const exact = suggestions.data.filter((x) => x.score >= 1).map((x) => x.dispatchId)
    if (exact.length) setD((x) => (x.loads.length ? x : { ...x, loads: exact }))
  }, [approved, suggestions.data, trip.loads.length])
  const dieselL = d.fuel.filter((f) => f.kind === 'diesel').reduce((s, f) => s + toLitres(num(f.qty) ?? 0, f.qtyUnit), 0)

  const trucks = (units.data ?? []).filter((u) => u.kind === 'truck' && u.status === 'active')
  const trailers = (units.data ?? []).filter((u) => u.kind === 'trailer' && u.status === 'active')
  const trailerNumbers = new Set(trailers.map((u) => u.unitNumber.toLowerCase()))

  const saveChanges = useCallback(async () => {
    const nextErrors: Record<string, string> = {}
    const run = async (key: string, e: TripEdit) => {
      try {
        await edit.mutateAsync({ id: trip.id, edit: e })
      } catch (err) {
        nextErrors[key] = err instanceof Error ? err.message : 'Could not save'
      }
    }
    for (const k of dirtyHeader) await run(k, { field: k, value: d.header[k] || null })
    for (const s of dirtySections) await run(s, { section: s, lines: toLines(d, s) } as TripEdit)
    setErrors(nextErrors)
    // Saved: let the next server version replace the draft.
    if (!Object.keys(nextErrors).length) shown.current = d
    return Object.keys(nextErrors).length === 0
  }, [d, dirtyHeader, dirtySections, edit, trip.id])

  const goNext = useCallback(() => {
    if (doc.nextId && doc.nextId !== doc.id) void navigate({ to: '/review/$documentId', params: { documentId: doc.nextId } })
    else void navigate({ to: '/review' })
  }, [doc.id, doc.nextId, navigate])

  const approve = useCallback(async () => {
    if (saving) return
    setSaving(true)
    try {
      if (!(await saveChanges())) {
        toast.error('Fix the highlighted fields first')
        return
      }
      await setStatus.mutateAsync({ ids: [trip.id], status: 'approved' })
      toast.success(`${doc.recordLabel ?? 'Trip'} approved`, { description: earnings != null ? `Earnings ${formatMinor(earnings)}` : undefined })
      goNext()
    } catch (err) {
      toast.error('Not approved yet', { description: err instanceof Error ? err.message : undefined })
    } finally {
      setSaving(false)
    }
  }, [saving, saveChanges, setStatus, trip.id, doc.recordLabel, earnings, goNext])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === 'Enter') {
        e.preventDefault()
        void approve()
      } else if (e.key === 'Backspace' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault()
        setRejectOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [approve])

  const hInput = (k: HeaderKey, extra?: { numeric?: boolean; type?: string; list?: string }) => (
    <input
      {...cc(k, d.header[k])}
      className={cn(inputCls, extra?.numeric && 'num text-right', errors[k] || flagsFor(k).some((f) => f.severity === 'error') ? errCls : 'border-line', confidenceTone(conf[k]))}
      type={extra?.type}
      inputMode={extra?.numeric ? 'decimal' : undefined}
      list={extra?.list}
      autoComplete="off"
      value={d.header[k]}
      onChange={(e) => setH(k, e.target.value)}
    />
  )
  const updateLine = <K extends 'fuel' | 'stops' | 'expenses' | 'layovers'>(section: K, i: number, patch: Partial<Draft[K][number]>) =>
    setD((x) => ({ ...x, [section]: (x[section] as Draft[K]).map((row, j) => (j === i ? { ...row, ...patch } : row)) }))
  const removeLine = (section: 'fuel' | 'stops' | 'expenses' | 'layovers', i: number) => setD((x) => ({ ...x, [section]: (x[section] as unknown[]).filter((_, j) => j !== i) }))
  const lastDate = d.header.endDate || d.header.startDate

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Samsara strip: distance check and the driver on the ELD */}
        <div className={cn('flex flex-wrap items-center gap-2 border-b border-line-subtle px-4 py-2.5 text-xs', trip.samsara.status === 'mismatch' ? 'bg-error-bg/40' : 'bg-muted/60')}>
          <Radio className="size-3.5 text-fg-3" />
          <SamsaraTick status={trip.samsara.status} />
          <span className="text-fg-2">{trip.samsara.detail}</span>
          {dirtyCount > 0 && <span className="ml-auto text-fg-3">Re-checked against Samsara when you save</span>}
        </div>
        {recordFlags.length > 0 && (
          <div className={cn('space-y-2 border-b border-line-subtle px-4 py-3', recordFlags.some((f) => f.severity !== 'info') ? 'bg-error-bg/40' : 'bg-muted/60')}>
            {recordFlags.map((f) => (
              <div key={f.id} className="flex flex-wrap items-center gap-2 text-xs">
                <FlagChip rule={f.rule} severity={f.severity} />
                <span className="text-fg-2">{f.detail}</span>
              </div>
            ))}
          </div>
        )}
        <form className="space-y-6 p-4" onSubmit={(e) => (e.preventDefault(), void approve())}>
          <datalist id="fleet-trucks">{trucks.map((u) => <option key={u.id} value={u.unitNumber} />)}</datalist>
          <datalist id="fleet-trailers">{trailers.map((u) => <option key={u.id} value={u.unitNumber} />)}</datalist>
          <datalist id="fleet-drivers">{drivers.data?.filter((x) => x.status === 'active').map((x) => <option key={x.id} value={x.name} />)}</datalist>

          <fieldset>
            <Legend>Trip</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Trip numbers" confidence={conf.tripNumbers} flags={flagsFor('tripNumbers')}>{hInput('tripNumbers')}</Field>
              <Field label="Truck #" confidence={conf.unit} flags={flagsFor('unit')}>
                {hInput('unit', { list: 'fleet-trucks' })}
                <ReadAs read={read.unit} current={d.header.unit} />
              </Field>
              <Field label="Start date" confidence={conf.startDate} flags={flagsFor('startDate')}>{hInput('startDate', { type: 'date' })}</Field>
              <Field label="End date" confidence={conf.endDate} flags={flagsFor('endDate')}>{hInput('endDate', { type: 'date' })}</Field>
              <Field label="Odometer start (km)" confidence={conf.odometerStartKm} flags={flagsFor('odometerStartKm')}>
                {hInput('odometerStartKm', { numeric: true })}
                {flagsFor('odometerStartKm').some((f) => f.rule === 'odometer_from_samsara') && (
                  <span className="block text-[11.5px] text-fg-3">From Samsara</span>
                )}
              </Field>
              <Field label="Odometer end (km)" confidence={conf.odometerEndKm} flags={flagsFor('odometerEndKm')}>
                {hInput('odometerEndKm', { numeric: true })}
                {flagsFor('odometerEndKm').some((f) => f.rule === 'odometer_from_samsara') && (
                  <span className="block text-[11.5px] text-fg-3">From Samsara</span>
                )}
              </Field>
              {!approved && trip.unit && trip.startDate && trip.endDate && (!d.header.odometerStartKm.trim() || !d.header.odometerEndKm.trim()) && (
                <div className="sm:col-span-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={fillOdo.isPending || saving}
                    onClick={() => {
                      void (async () => {
                        try {
                          if (!(await saveChanges())) {
                            toast.error('Save the truck and dates first')
                            return
                          }
                          await fillOdo.mutateAsync(trip.id)
                          toast.success('Odometer filled from Samsara')
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : 'Could not fill from Samsara')
                        }
                      })()
                    }}
                  >
                    Fill from Samsara
                  </Button>
                </div>
              )}
              <Field label="Personal km" confidence={conf.personalKm}>{hInput('personalKm', { numeric: true })}</Field>
              <Field label="Trip distance" flags={flagsFor('km')}>
                <p className={cn('flex h-9 items-center gap-2 rounded-control bg-muted px-2.5 text-[13.5px]', km != null && km < 0 && 'text-error')}>
                  <span className="num">{formatKm(km)}</span>
                  <span className="text-fg-3">·</span>
                  <span className="num">{formatMiles(miles)}</span>
                </p>
              </Field>
            </div>
          </fieldset>

          <fieldset>
            <Legend
              action={d.drivers.length < MAX_DRIVERS && <AddRow label="Add driver (team)" onClick={() => setD((x) => ({ ...x, drivers: [...x.drivers, { name: '' }] }))} />}
            >
              {d.drivers.length > 1 ? 'Drivers · team' : 'Driver'}
            </Legend>
            <div className="space-y-2">
              {d.drivers.map((dr, i) => {
                const known = !dr.name.trim() || (drivers.data ?? []).some((x) => x.name.toLowerCase() === dr.name.trim().toLowerCase())
                return (
                  <div key={i} className="grid grid-cols-[1fr_auto_1.75rem] items-start gap-2">
                    <div className="min-w-0 space-y-1">
                      <input
                        {...cc(`drivers.${i}`, dr.name)}
                        className={cn(inputCls, 'border-line', confidenceTone(conf[`drivers.${i}`]), !known && 'border-review')}
                        list="fleet-drivers"
                        autoComplete="off"
                        placeholder={i === 0 ? 'Driver' : 'Second driver'}
                        value={dr.name}
                        onChange={(e) => setD((x) => ({ ...x, drivers: x.drivers.map((y, j) => (j === i ? { name: e.target.value } : y)) }))}
                        aria-label={i === 0 ? 'Driver' : 'Second driver'}
                      />
                      <ReadAs read={read[`drivers.${i}`]} current={dr.name} />
                      {!known && <p className="text-[11px] text-review">Not on the driver list. Saving picks the closest match, or keeps the name as written.</p>}
                    </div>
                    <ConfidenceMark confidence={conf[`drivers.${i}`] ?? null} className="pt-2.5" />
                    {d.drivers.length > 1 ? <RemoveRow label={`Remove driver ${i + 1}`} onClick={() => setD((x) => ({ ...x, drivers: x.drivers.filter((_, j) => j !== i) }))} /> : <span />}
                  </div>
                )
              })}
              {flagsFor('drivers.0').map((f) => (
                <p key={f.id} className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-fg-2"><FlagChip rule={f.rule} severity={f.severity} />{f.detail}</p>
              ))}
              {errors.drivers && <p role="alert" className="text-[11.5px] text-error">{errors.drivers}</p>}
              <TripDriverPay trip={trip} className="pt-1" />
            </div>
          </fieldset>

          <fieldset className="rounded-panel border border-accent/30 bg-accent-subtle/40 p-3">
            <Legend>Loads on this trip · from dispatch</Legend>
            <LoadPicker rows={rows} chosen={d.loads} onChange={(ids) => setD((x) => ({ ...x, loads: ids }))} miles={miles} cur={cur} loading={suggestions.isPending && !approved} disabled={approved} />
            {errors.loads && <p role="alert" className="mt-1 text-[11.5px] text-error">{errors.loads}</p>}
            {!d.loads.length &&
              (rateOpen || d.header.rateMinorPerMile ? (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="Rate per mile ($), only when there is no dispatch">
                    <input className={cn(inputCls, 'num text-right', rate == null ? 'border-review' : 'border-line')} inputMode="decimal" placeholder="e.g. 2.65" value={d.header.rateMinorPerMile} onChange={(e) => setH('rateMinorPerMile', e.target.value)} />
                  </Field>
                  <Field label="Earnings (rate × miles)">
                    <p className="num flex h-9 items-center rounded-control bg-surface px-2.5 text-[13.5px] font-semibold">{earnings == null ? <span className="font-normal text-fg-3">Enter the rate</span> : formatMinor(earnings)}</p>
                  </Field>
                </div>
              ) : (
                <button type="button" className="mt-2 text-[12px] text-accent hover:underline" onClick={() => setRateOpen(true)}>
                  No dispatch for this trip? Enter a rate per mile instead
                </button>
              ))}
          </fieldset>

          <fieldset>
            <Legend action={<AddRow label="Add fill-up" onClick={() => setD((x) => ({ ...x, fuel: [...x.fuel, { kind: 'diesel', date: lastDate, station: '', city: '', region: '', qty: '', qtyUnit: 'L' }] }))} />}>
              Fill-ups · {formatLitres(dieselL)} diesel{km != null && km > 0 && dieselL > 0 ? ` · ${(km / dieselL).toFixed(2)} km/L` : ''}
            </Legend>
            <div className="-mx-1 overflow-x-auto px-1">
            <div className="min-w-[40rem] space-y-1.5">
              <div className="grid grid-cols-[5.5rem_7.5rem_1fr_3.5rem_5rem_4.5rem_4.5rem_3.25rem_1.75rem] gap-1.5 text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase">
                <span>Kind</span><span>Date</span><span>Station, city</span><span>Prov</span><span className="text-right">Qty</span><span>Unit</span><span className="text-right">Litres</span><span>Conf.</span><span />
              </div>
              {d.fuel.map((f, i) => {
                const fl = lineFlags(`fuel.${i}.`)
                const k = (field: string) => `fuel.${i}.${field}`
                return (
                  <div key={f.id ?? `new-${i}`} className="grid grid-cols-[5.5rem_7.5rem_1fr_3.5rem_5rem_4.5rem_4.5rem_3.25rem_1.75rem] items-center gap-1.5">
                    <select className={cellCls} value={f.kind} onChange={(e) => updateLine('fuel', i, { kind: e.target.value as FuelKind })} aria-label={`Fill-up ${i + 1} kind`}>
                      <option value="diesel">Diesel</option><option value="reefer">Reefer</option><option value="def">DEF</option>
                    </select>
                    <input type="date" {...cc(k('date'), f.date)} className={cn(cellCls, 'num', confidenceTone(conf[k('date')]))} value={f.date} onChange={(e) => updateLine('fuel', i, { date: e.target.value })} aria-label={`Fill-up ${i + 1} date`} />
                    <input {...cc(k('station'), f.station)} className={cn(cellCls, confidenceTone(Math.min(conf[k('station')] ?? 1, conf[k('city')] ?? 1)), fl.some((x) => x.field?.endsWith('station') && x.severity === 'error') && errCls)} value={[f.station, f.city].filter(Boolean).join(', ')} onChange={(e) => { const [station = '', ...rest] = e.target.value.split(','); updateLine('fuel', i, { station: station.trim(), city: rest.join(',').trim() }) }} aria-label={`Fill-up ${i + 1} station`} />
                    <input {...cc(k('region'), f.region)} className={cn(cellCls, 'uppercase', confidenceTone(conf[k('region')]))} value={f.region} maxLength={2} onChange={(e) => updateLine('fuel', i, { region: e.target.value.toUpperCase() })} aria-label={`Fill-up ${i + 1} province or state`} />
                    <input {...cc(k('qty'), f.qty)} className={cn(cellCls, 'num text-right', confidenceTone(conf[k('qty')]), fl.some((x) => x.field?.endsWith('qty')) && errCls)} inputMode="decimal" value={f.qty} onChange={(e) => updateLine('fuel', i, { qty: e.target.value })} aria-label={`Fill-up ${i + 1} quantity`} />
                    <select {...cc(k('unit'))} className={cn(cellCls, confidenceTone(conf[k('unit')]))} value={f.qtyUnit} onChange={(e) => updateLine('fuel', i, { qtyUnit: e.target.value as VolumeUnit })} aria-label={`Fill-up ${i + 1} unit`}>
                      <option value="L">L</option><option value="gal">US gal</option>
                    </select>
                    <span className="num text-right text-[12.5px] text-fg-2">{num(f.qty) == null ? '—' : toLitres(num(f.qty)!, f.qtyUnit).toFixed(1)}</span>
                    <ConfidenceMark confidence={rowConf(`fuel.${i}.`)} />
                    <RemoveRow label={`Remove fill-up ${i + 1}`} onClick={() => removeLine('fuel', i)} />
                    <LineFlags flags={fl} />
                  </div>
                )
              })}
              {errors.fuel && <p role="alert" className="text-[11.5px] text-error">{errors.fuel}</p>}
            </div>
            </div>
          </fieldset>

          <fieldset>
            <Legend action={<AddRow label="Add stop" onClick={() => setD((x) => ({ ...x, stops: [...x.stops, { date: lastDate, city: '', region: '', customer: '', rawTrailerText: x.stops.at(-1)?.rawTrailerText ?? '', marks: [] }] }))} />}>Stops · trailer per stop</Legend>
            <div className="-mx-1 space-y-2 overflow-x-auto px-1 [&>*]:min-w-[34rem]">
              {d.stops.map((s, i) => {
                const fl = lineFlags(`stops.${i}.`)
                const unknown = !!s.rawTrailerText && !trailerNumbers.has(s.rawTrailerText.trim().toLowerCase())
                const k = (field: string) => `stops.${i}.${field}`
                return (
                  <div key={s.id ?? `new-${i}`} className="rounded-lg border border-line-subtle p-2">
                    <div className="grid grid-cols-[7.5rem_1fr_3.5rem_1fr_6rem_3.25rem_1.75rem] items-center gap-1.5">
                      <input type="date" {...cc(k('date'), s.date)} className={cn(cellCls, 'num', confidenceTone(conf[k('date')]))} value={s.date} onChange={(e) => updateLine('stops', i, { date: e.target.value })} aria-label={`Stop ${i + 1} date`} />
                      <input {...cc(k('city'), s.city)} className={cn(cellCls, confidenceTone(conf[k('city')]))} placeholder="City" value={s.city} onChange={(e) => updateLine('stops', i, { city: e.target.value })} aria-label={`Stop ${i + 1} city`} />
                      <input {...cc(k('region'), s.region)} className={cn(cellCls, 'uppercase', confidenceTone(conf[k('region')]))} maxLength={2} value={s.region} onChange={(e) => updateLine('stops', i, { region: e.target.value.toUpperCase() })} aria-label={`Stop ${i + 1} province or state`} />
                      <input {...cc(k('customer'), s.customer)} className={cn(cellCls, confidenceTone(conf[k('customer')]))} placeholder="Customer" value={s.customer} onChange={(e) => updateLine('stops', i, { customer: e.target.value })} aria-label={`Stop ${i + 1} customer`} />
                      <input {...cc(k('trailer'), s.rawTrailerText)} className={cn(cellCls, 'num', confidenceTone(conf[k('trailer')]), unknown && lowCls)} list="fleet-trailers" placeholder="Trailer #" value={s.rawTrailerText} onChange={(e) => updateLine('stops', i, { rawTrailerText: e.target.value })} aria-label={`Stop ${i + 1} trailer`} />
                      <ConfidenceMark confidence={rowConf(`stops.${i}.`)} />
                      <RemoveRow label={`Remove stop ${i + 1}`} onClick={() => removeLine('stops', i)} />
                    </div>
                    <ReadAs read={read[k('trailer')]} current={s.rawTrailerText} label="Trailer" />
                    {unknown && <p className="mt-1 text-[11px] text-review">Trailer {s.rawTrailerText} isn't on the trailer list.</p>}
                    <div className={cn('mt-1.5 flex flex-wrap gap-1 rounded', confidenceTone(conf[k('marks')]) && 'ring-1 ring-review ring-offset-2 ring-offset-surface')} title={conf[k('marks')] != null ? `Ticks read with ${Math.round(conf[k('marks')]! * 100)}% confidence` : undefined}>
                      {(Object.keys(MARK_LABEL) as StopMark[]).map((m) => {
                        const on = s.marks.includes(m)
                        return (
                          <button key={m} type="button" aria-pressed={on} onClick={() => updateLine('stops', i, { marks: on ? s.marks.filter((x) => x !== m) : [...s.marks, m] })} className={cn('rounded-full border px-2 py-0.5 text-[11px]', on ? 'border-accent bg-accent-subtle text-accent' : 'border-line text-fg-3 hover:text-fg')}>
                            {MARK_LABEL[m]}
                          </button>
                        )
                      })}
                    </div>
                    <LineFlags flags={fl} />
                  </div>
                )
              })}
              {errors.stops && <p role="alert" className="text-[11.5px] text-error">{errors.stops}</p>}
            </div>
          </fieldset>

          <fieldset>
            <Legend action={<AddRow label="Add expense" onClick={() => setD((x) => ({ ...x, expenses: [...x.expenses, { date: lastDate, rawUnitText: x.header.unit, description: '', category: 'toll', cadWritten: '', usdWritten: '', location: '' }] }))} />}>
              Expenses · CAD and USD as written
            </Legend>
            <div className="-mx-1 overflow-x-auto px-1">
            <div className="min-w-[38rem] space-y-1.5">
              <div className="grid grid-cols-[7.5rem_5.5rem_1fr_5.5rem_5rem_5rem_3.25rem_1.75rem] gap-1.5 text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase">
                <span>Date</span><span>Unit #</span><span>Description · location</span><span>Kind</span><span className="text-right">CAD$</span><span className="text-right">USD$</span><span>Conf.</span><span />
              </div>
              {d.expenses.map((e, i) => {
                const saved = trip.expenses.find((x) => x.id === e.id)
                const k = (field: string) => `expenses.${i}.${field}`
                return (
                  <div key={e.id ?? `new-${i}`} className="grid grid-cols-[7.5rem_5.5rem_1fr_5.5rem_5rem_5rem_3.25rem_1.75rem] items-center gap-1.5">
                    <input type="date" {...cc(k('date'), e.date)} className={cn(cellCls, 'num', confidenceTone(conf[k('date')]))} value={e.date} onChange={(ev) => updateLine('expenses', i, { date: ev.target.value })} aria-label={`Expense ${i + 1} date`} />
                    <input {...cc(k('unit'), e.rawUnitText)} className={cn(cellCls, 'num', confidenceTone(conf[k('unit')]))} value={e.rawUnitText} onChange={(ev) => updateLine('expenses', i, { rawUnitText: ev.target.value })} aria-label={`Expense ${i + 1} unit`} />
                    <input {...cc(k('description'), e.description)} className={cn(cellCls, confidenceTone(Math.min(conf[k('description')] ?? 1, conf[k('location')] ?? 1)))} value={[e.description, e.location].filter(Boolean).join(' · ')} onChange={(ev) => { const [desc = '', ...loc] = ev.target.value.split('·'); updateLine('expenses', i, { description: desc.trim(), location: loc.join('·').trim() }) }} aria-label={`Expense ${i + 1} description and location`} />
                    <select className={cellCls} value={e.category} onChange={(ev) => updateLine('expenses', i, { category: ev.target.value as ExpenseCategory })} aria-label={`Expense ${i + 1} kind`}>
                      <option value="border">Border</option><option value="toll">Toll</option><option value="scale">Scale</option><option value="other">Other</option>
                    </select>
                    <input {...cc(k('cad'), e.cadWritten)} className={cn(cellCls, 'num text-right', confidenceTone(conf[k('cad')]))} inputMode="decimal" value={e.cadWritten} onChange={(ev) => updateLine('expenses', i, { cadWritten: ev.target.value })} aria-label={`Expense ${i + 1} CAD`} />
                    <input {...cc(k('usd'), e.usdWritten)} className={cn(cellCls, 'num text-right', confidenceTone(conf[k('usd')]))} inputMode="decimal" value={e.usdWritten} onChange={(ev) => updateLine('expenses', i, { usdWritten: ev.target.value })} aria-label={`Expense ${i + 1} USD`} />
                    <ConfidenceMark confidence={rowConf(`expenses.${i}.`)} />
                    <RemoveRow label={`Remove expense ${i + 1}`} onClick={() => removeLine('expenses', i)} />
                    <LineFlags flags={lineFlags(`expenses.${i}.`)} />
                    {saved && saved.usdWrittenMinor != null && (
                      <p className="col-span-full -mt-0.5 pl-1 text-[11px] text-fg-3">
                        Counted as <Money money={saved.money} mode={cur} /> at the Bank of Canada rate for {saved.date}; the driver's CAD figure is only a cross-check.
                      </p>
                    )}
                  </div>
                )
              })}
              {!d.expenses.length && <p className="text-xs text-fg-3">No expenses written on this envelope.</p>}
              {errors.expenses && <p role="alert" className="text-[11.5px] text-error">{errors.expenses}</p>}
            </div>
            </div>
          </fieldset>

          <fieldset>
            <Legend action={<AddRow label="Add layover" onClick={() => setD((x) => ({ ...x, layovers: [...x.layovers, { from: lastDate, to: lastDate, location: '' }] }))} />}>Layovers</Legend>
            <div className="space-y-1.5">
              {d.layovers.map((l, i) => (
                <div key={l.id ?? `new-${i}`} className="grid grid-cols-[7.5rem_7.5rem_1fr_1.75rem] items-center gap-1.5">
                  <input type="date" {...cc(`layovers.${i}.date`, l.from)} className={cn(cellCls, 'num', confidenceTone(conf[`layovers.${i}.date`]))} value={l.from} onChange={(e) => updateLine('layovers', i, { from: e.target.value })} aria-label={`Layover ${i + 1} from`} />
                  <input type="date" className={cn(cellCls, 'num')} value={l.to} onChange={(e) => updateLine('layovers', i, { to: e.target.value })} aria-label={`Layover ${i + 1} to`} />
                  <input {...cc(`layovers.${i}.location`, l.location)} className={cn(cellCls, confidenceTone(conf[`layovers.${i}.location`]))} value={l.location} onChange={(e) => updateLine('layovers', i, { location: e.target.value })} aria-label={`Layover ${i + 1} location`} />
                  <RemoveRow label={`Remove layover ${i + 1}`} onClick={() => removeLine('layovers', i)} />
                </div>
              ))}
              {!d.layovers.length && <p className="text-xs text-fg-3">No layovers.</p>}
            </div>
          </fieldset>
          {Object.entries(errors).filter(([k, v]) => v && HEADER_ORDER.includes(k as HeaderKey)).map(([k, v]) => <p key={k} role="alert" className="text-[11.5px] text-error">{v}</p>)}
        </form>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-muted px-4 py-2.5">
        <span className="mr-auto text-xs text-fg-3">
          {dirtyCount ? <span className="text-accent">{dirtyCount} unsaved change(s)</span> : 'No changes'}
          <span className="hidden sm:inline"> · <Kbd>⌘</Kbd>+<Kbd>Enter</Kbd> approve & next</span>
        </span>
        {!approved && (
          <Button size="sm" variant="ghost" onClick={() => setRejectOpen(true)}>
            <ThumbsDown className="size-4" /> Reject
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={!dirtyCount} loading={saving && !setStatus.isPending} onClick={async () => { setSaving(true); const ok = await saveChanges(); setSaving(false); if (ok) toast.success('Saved', { description: 'Re-checked against Samsara; still in the queue.' }) }}>
          <Save className="size-4" /> Save
        </Button>
        {!approved && (
          <Button size="sm" onClick={() => void approve()} loading={saving}>
            <ThumbsUp className="size-4" /> Approve & next
          </Button>
        )}
      </footer>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title="Reject this envelope?" description="The photos are kept and the reason is logged. Use this for duplicates or unreadable photos.">
          <div className="space-y-3">
            <Textarea label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. duplicate of trip 6478" autoFocus />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setRejectOpen(false)}>Cancel</Button>
              <Button size="sm" variant="danger" disabled={!reason.trim()} loading={reject.isPending} onClick={() => reject.mutate({ id: doc.id, reason }, { onSuccess: () => { setRejectOpen(false); toast('Envelope rejected'); goNext() } })}>
                Reject
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
