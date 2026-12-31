import { useNavigate } from '@tanstack/react-router'
import { Check, CircleSlash, Plus, Save, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { matchBest } from '@shared/match'
import type { CheckState, DocumentDetail, InspectionCheck, TrailerInspection, WorkLine, WorkOrder } from '@shared/types'
import { AXLES, inspectionAttention, MIN_BRAKE_32NDS, MIN_TREAD_32NDS, TIRE_POSITIONS, WO_TEMPLATE_LABEL } from '@shared/workOrders'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { Textarea } from '@/registry/components/textarea/textarea'
import { ConfidenceMark, confidenceTone } from '~/components/ops/ConfidenceMark'
import { FlagChip } from '~/components/ops/FlagChip'
import { Kbd } from '~/components/ops/Page'
import { useRejectDocument, useSetReviewStatus, useUnitOptions } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { inputCls } from './ReviewField'
import { useRecordEditor } from './useRecordEditor'

// ------------------------------------------------------------------ draft (strings while editing)

type HeaderKey = 'units' | 'openedOn' | 'inspectedBy' | 'odometer' | 'makeModelYear' | 'plate' | 'vin'
interface Draft {
  header: Record<HeaderKey, string>
  lines: WorkLine[]
  inspection: TrailerInspection | null
}

function fromWo(w: WorkOrder): Draft {
  return {
    header: {
      units: w.units.length ? w.units.map((u) => u.unitNumber).join(', ') : (w.rawUnitText ?? ''),
      openedOn: w.openedOn ?? '',
      inspectedBy: w.inspectedBy ?? '',
      odometer: w.odometer == null ? '' : String(w.odometer),
      makeModelYear: w.vehicle.makeModelYear ?? '',
      plate: w.vehicle.plate ?? '',
      vin: w.vehicle.vin ?? '',
    },
    lines: w.lines.length ? w.lines.map((l) => ({ ...l })) : [{ task: '', partsUsed: '' }],
    inspection: w.inspection ? structuredClone(w.inspection) : null,
  }
}

const HEADER: HeaderKey[] = ['units', 'openedOn', 'inspectedBy', 'makeModelYear', 'plate', 'vin']
const cellCls = 'h-8 w-full rounded-[0.6rem] border border-line bg-surface px-2 text-[12.5px] outline-none focus:border-accent'
const num = (s: string) => {
  const n = Number(String(s).replace(/[^0-9.]/g, ''))
  return String(s).trim() && Number.isFinite(n) ? n : null
}

function Legend({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <legend className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">{children}</legend>
      {action && <span className="ml-auto">{action}</span>}
    </div>
  )
}

function Field({ label, confidence, children, hint }: { label: string; confidence?: number; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1">
      <span className="flex items-center gap-2 text-[12px] font-medium text-fg-2">
        {label}
        <ConfidenceMark confidence={confidence ?? null} className="ml-auto" />
      </span>
      {children}
      {hint}
    </label>
  )
}

/** ✓ / ✗ / blank, like the paper. */
function CheckToggle({ state, onChange, label }: { state: CheckState; onChange: (s: CheckState) => void; label: string }) {
  const opt = (s: CheckState, icon: ReactNode, title: string, tone: string) => (
    <button type="button" aria-pressed={state === s} title={title} aria-label={`${label}: ${title}`} onClick={() => onChange(s)} className={cn('grid size-7 place-items-center rounded-md border text-fg-3', state === s ? tone : 'border-line hover:text-fg')}>
      {icon}
    </button>
  )
  return (
    <span className="flex shrink-0 gap-1">
      {opt('good', <Check className="size-3.5" />, 'Good', 'border-approved bg-approved-bg text-approved')}
      {opt('attention', <X className="size-3.5" />, 'Needs attention', 'border-error bg-error-bg text-error')}
      {opt(null, <CircleSlash className="size-3.5" />, 'Not checked', 'border-line-strong bg-muted text-fg-2')}
    </span>
  )
}

// ------------------------------------------------------------------ the form

/** Review for work orders on the paper templates: the truck repair sheet and the trailer inspection sheet. */
export function WorkOrderReviewForm({ doc, wo }: { doc: DocumentDetail; wo: WorkOrder }) {
  const navigate = useNavigate()
  const editor = useRecordEditor('work-orders')
  const setStatus = useSetReviewStatus('work-orders')
  const reject = useRejectDocument()
  const units = useUnitOptions()
  const initial = useMemo(() => fromWo(wo), [wo])
  const [d, setD] = useState<Draft>(initial)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  // Follow the server only while nothing is unsaved here (same rule as the trip form).
  const shown = useRef(initial)
  useEffect(() => {
    setD((cur) => (JSON.stringify(cur) === JSON.stringify(shown.current) ? initial : cur))
    shown.current = initial
  }, [initial])

  const conf = doc.recordConfidence ?? {}
  const read = doc.recordRead ?? {}
  const repair = wo.template === 'repair'
  const approved = wo.reviewStatus === 'approved'
  const recordFlags = doc.flags.filter((f) => !f.field && f.rule !== 'possible_duplicate')

  const dirtyHeader = HEADER.filter((k) => d.header[k] !== initial.header[k])
  const linesDirty = JSON.stringify(d.lines.filter((l) => l.task || l.partsUsed)) !== JSON.stringify(initial.lines.filter((l) => l.task || l.partsUsed))
  const inspDirty = JSON.stringify(d.inspection) !== JSON.stringify(initial.inspection)
  const dirtyCount = dirtyHeader.length + (linesDirty ? 1 : 0) + (inspDirty ? 1 : 0)

  // Best guess from the fleet list: the VIN (or plate) written on the sheet points at a unit. A strong check, not a guess.
  const allUnits = units.data ?? []
  const vinMatch = useMemo(() => {
    if (!repair || !d.header.vin.trim()) return null
    const m = matchBest(d.header.vin, allUnits.filter((u) => u.vin).map((u) => ({ value: u.unitNumber, label: u.unitNumber, keys: [u.vin!] })), 'code')
    return m.best
  }, [repair, d.header.vin, allUnits])
  const writtenUnit = d.header.units.split(/[,\s]+/)[0]?.trim() ?? ''

  const attention = inspectionAttention(d.inspection)

  const saveChanges = useCallback(async () => {
    const next: Record<string, string> = {}
    const run = async (key: string, value: string, previous: string) => {
      try {
        await editor.save(wo.id, key, value, previous, { silent: true })
      } catch (err) {
        next[key] = err instanceof Error ? err.message : 'Could not save'
      }
    }
    for (const k of dirtyHeader) await run(k, d.header[k], initial.header[k])
    if (linesDirty) await run('lines', JSON.stringify(d.lines.filter((l) => l.task || l.partsUsed)), JSON.stringify(initial.lines))
    if (inspDirty && d.inspection) await run('inspection', JSON.stringify(d.inspection), JSON.stringify(initial.inspection))
    setErrors(next)
    if (!Object.keys(next).length) shown.current = d
    return Object.keys(next).length === 0
  }, [d, dirtyHeader, editor, initial, inspDirty, linesDirty, wo.id])

  const goNext = useCallback(() => {
    if (doc.nextId && doc.nextId !== doc.id) void navigate({ to: '/review/$documentId', params: { documentId: doc.nextId } })
    else void navigate({ to: '/review' })
  }, [doc.id, doc.nextId, navigate])

  const approve = useCallback(async () => {
    if (saving) return
    setSaving(true)
    try {
      if (!d.header.openedOn.trim()) {
        setErrors((s) => ({ ...s, openedOn: 'A date is required. Use the day the work was done.' }))
        toast.error('Add a date first')
        return
      }
      if (!(await saveChanges())) {
        toast.error('Fix the highlighted fields first')
        return
      }
      await setStatus.mutateAsync({ ids: [wo.id], status: 'approved' })
      toast.success(`${doc.recordLabel ?? 'Work order'} approved`, { description: attention.length ? `${attention.length} item(s) need attention` : undefined })
      goNext()
    } catch (err) {
      toast.error('Not approved yet', { description: err instanceof Error ? err.message : undefined })
    } finally {
      setSaving(false)
    }
  }, [saving, saveChanges, setStatus, wo.id, doc.recordLabel, attention.length, goNext, d.header.openedOn])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        void approve()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [approve])

  const setH = (k: HeaderKey, v: string) => setD((x) => ({ ...x, header: { ...x.header, [k]: v } }))
  const hInput = (k: HeaderKey, extra?: { type?: string; numeric?: boolean; list?: string; mono?: boolean }) => (
    <input
      className={cn(inputCls, 'border-line', extra?.numeric && 'num text-right', extra?.mono && 'font-mono text-[12.5px] uppercase', confidenceTone(conf[k]), errors[k] && 'border-error')}
      type={extra?.type}
      list={extra?.list}
      required={k === 'openedOn'}
      inputMode={extra?.numeric ? 'numeric' : undefined}
      autoComplete="off"
      value={d.header[k]}
      onChange={(e) => setH(k, e.target.value)}
      title={conf[k] != null ? `Confidence ${Math.round(conf[k]! * 100)}%` : undefined}
    />
  )
  const paperSays = (key: string, current: string) => {
    const r = read[key]
    if (!r || r.trim().toLowerCase() === current.trim().toLowerCase()) return null
    return <p className="text-[11px] text-fg-3">paper says <span className="font-medium text-fg-2">“{r}”</span></p>
  }
  const setInsp = (patch: (i: TrailerInspection) => TrailerInspection) => setD((x) => (x.inspection ? { ...x, inspection: patch(structuredClone(x.inspection)) } : x))

  const checklist = (group: 'reefer' | 'exterior' | 'undercarriage', title: string) => (
    <fieldset>
      <Legend>{title}</Legend>
      <div className="divide-y divide-line-subtle rounded-lg border border-line-subtle">
        {d.inspection![group].map((c: InspectionCheck, i) => {
          const key = `inspection.${group}.${c.key}`
          return (
            <div key={c.key} className={cn('flex flex-wrap items-center gap-2 px-2 py-1.5', c.state === 'attention' && 'bg-error-bg/40')}>
              <CheckToggle state={c.state} label={c.label} onChange={(s) => setInsp((x) => (x[group][i] = { ...x[group][i]!, state: s }, x))} />
              <span className={cn('min-w-[9rem] flex-1 text-[12.5px]', c.state === 'attention' && 'font-medium text-error')}>{c.label}</span>
              <input className={cn(cellCls, 'w-40 flex-none')} placeholder="Note" value={c.note} onChange={(e) => setInsp((x) => (x[group][i] = { ...x[group][i]!, note: e.target.value }, x))} aria-label={`${c.label} note`} />
              <ConfidenceMark confidence={conf[key] ?? null} />
            </div>
          )
        })}
      </div>
    </fieldset>
  )

  const insp = d.inspection
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle bg-muted/60 px-4 py-2.5 text-xs">
          <span className="rounded-full bg-accent-subtle px-2 py-0.5 font-medium text-accent">{WO_TEMPLATE_LABEL[wo.template]}</span>
          {repair && vinMatch && (
            <span className={cn('inline-flex items-center gap-1', vinMatch.candidate.label === writtenUnit && vinMatch.score >= 0.95 ? 'text-approved' : 'text-review')}>
              {vinMatch.candidate.label === writtenUnit && vinMatch.score >= 0.95 ? <Check className="size-3.5" /> : <TriangleAlert className="size-3.5" />}
              {vinMatch.candidate.label === writtenUnit
                ? vinMatch.score >= 0.95
                  ? `VIN on the sheet matches unit ${writtenUnit}`
                  : `VIN is close to unit ${writtenUnit}'s (${Math.round(vinMatch.score * 100)}%): check a character`
                : `VIN on the sheet belongs to unit ${vinMatch.candidate.label}, not ${writtenUnit || 'the unit written'}`}
            </span>
          )}
          {!repair && (
            <span className={attention.length ? 'text-error' : 'text-approved'}>
              {attention.length ? `${attention.length} item${attention.length > 1 ? 's' : ''} need attention` : 'Nothing marked for attention'}
            </span>
          )}
        </div>
        {recordFlags.length > 0 && (
          <div className="space-y-2 border-b border-line-subtle bg-error-bg/30 px-4 py-3">
            {recordFlags.map((f) => (
              <div key={f.id} className="flex flex-wrap items-center gap-2 text-xs"><FlagChip rule={f.rule} severity={f.severity} /><span className="text-fg-2">{f.detail}</span></div>
            ))}
          </div>
        )}
        <form className="space-y-6 p-4" onSubmit={(e) => (e.preventDefault(), void approve())}>
          <datalist id="fleet-wo-units">{allUnits.filter((u) => u.status === 'active').map((u) => <option key={u.id} value={u.unitNumber} />)}</datalist>
          <fieldset>
            <Legend>{repair ? 'Vehicle information' : 'Trailer'}</Legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={repair ? 'Unit #' : 'Trailer #'} confidence={conf.units} hint={paperSays('units', d.header.units)}>{hInput('units', { list: 'fleet-wo-units' })}</Field>
              <Field label={repair ? 'Date inspected' : 'Date'} confidence={conf.openedOn}>{hInput('openedOn', { type: 'date' })}</Field>
              {repair && <Field label="Make / model / year" confidence={conf.makeModelYear}>{hInput('makeModelYear')}</Field>}
              {repair && <Field label="License plate #" confidence={conf.plate}>{hInput('plate', { mono: true })}</Field>}
              {repair && <Field label="VIN" confidence={conf.vin} hint={paperSays('vin', d.header.vin)}>{hInput('vin', { mono: true })}</Field>}
              <Field label={repair ? 'Inspected by' : 'Mechanic'} confidence={conf.inspectedBy}>{hInput('inspectedBy')}</Field>
              {insp && (
                <>
                  <Field label="Reefer hours" confidence={conf.reeferHours}><input className={cn(inputCls, 'num border-line text-right', confidenceTone(conf.reeferHours))} value={insp.reeferHours} onChange={(e) => setInsp((x) => ({ ...x, reeferHours: e.target.value }))} /></Field>
                  <Field label="Coolant A"><input className={cn(inputCls, 'border-line')} value={insp.coolant} onChange={(e) => setInsp((x) => ({ ...x, coolant: e.target.value }))} /></Field>
                  <Field label="Oil added"><input className={cn(inputCls, 'border-line')} value={insp.oilAdded} onChange={(e) => setInsp((x) => ({ ...x, oilAdded: e.target.value }))} /></Field>
                </>
              )}
            </div>
            {Object.entries(errors).filter(([k]) => HEADER.includes(k as HeaderKey)).map(([k, v]) => <p key={k} role="alert" className="mt-2 text-[11.5px] text-error">{v}</p>)}
          </fieldset>

          {repair && (
            <fieldset>
              <Legend action={<button type="button" onClick={() => setD((x) => ({ ...x, lines: [...x.lines, { task: '', partsUsed: '' }] }))} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-accent hover:bg-accent-subtle"><Plus className="size-3" /> Add line</button>}>
                Work performed
              </Legend>
              <div className="-mx-1 overflow-x-auto px-1">
                <div className="min-w-[32rem] space-y-1.5">
                  <div className="grid grid-cols-[1fr_1fr_3.25rem_1.75rem] gap-1.5 text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase"><span>Task / description</span><span>Parts used</span><span>Conf.</span><span /></div>
                  {d.lines.map((l, i) => {
                    const ck = (f: string) => conf[`lines.${i}.${f}`]
                    const lineConf = [ck('task'), ck('partsUsed')].filter((x): x is number => x != null && x > 0)
                    return (
                      <div key={i} className="grid grid-cols-[1fr_1fr_3.25rem_1.75rem] items-center gap-1.5">
                        <input className={cn(cellCls, confidenceTone(ck('task')))} value={l.task} onChange={(e) => setD((x) => ({ ...x, lines: x.lines.map((y, j) => (j === i ? { ...y, task: e.target.value } : y)) }))} aria-label={`Line ${i + 1} task`} title={ck('task') != null ? `Confidence ${Math.round(ck('task')! * 100)}%` : undefined} />
                        <input className={cn(cellCls, confidenceTone(ck('partsUsed')))} value={l.partsUsed} onChange={(e) => setD((x) => ({ ...x, lines: x.lines.map((y, j) => (j === i ? { ...y, partsUsed: e.target.value } : y)) }))} aria-label={`Line ${i + 1} parts used`} />
                        <ConfidenceMark confidence={lineConf.length ? Math.min(...lineConf) : null} />
                        <button type="button" onClick={() => setD((x) => ({ ...x, lines: x.lines.filter((_, j) => j !== i) }))} aria-label={`Remove line ${i + 1}`} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-error-bg hover:text-error"><Trash2 className="size-3.5" /></button>
                      </div>
                    )
                  })}
                  {errors.lines && <p role="alert" className="text-[11.5px] text-error">{errors.lines}</p>}
                  <p className="text-[11.5px] text-fg-3">Parts listed here are suggested when you create a PO from this work order.</p>
                </div>
              </div>
            </fieldset>
          )}

          {insp && (
            <>
              {attention.length > 0 && (
                <div className="rounded-lg border border-error/40 bg-error-bg/40 p-3 text-[12.5px]">
                  <p className="mb-1 font-medium text-error">Needs attention</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-fg-2">{attention.map((a) => <li key={a}>{a}</li>)}</ul>
                </div>
              )}
              {checklist('reefer', 'Reefer unit')}
              <fieldset>
                <Legend>Reefer oil change</Legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Field label="Done">
                    <select className={cn(inputCls, 'border-line')} value={insp.reeferOilChange.done == null ? '' : insp.reeferOilChange.done ? 'yes' : 'no'} onChange={(e) => setInsp((x) => ({ ...x, reeferOilChange: { ...x.reeferOilChange, done: e.target.value === '' ? null : e.target.value === 'yes' } }))}>
                      <option value="">Not marked</option><option value="yes">Yes</option><option value="no">No</option>
                    </select>
                  </Field>
                  {(['lastDone', 'dueAt', 'airFilter', 'oilFilter', 'fuelFilter', 'litresUsed'] as const).map((k) => (
                    <Field key={k} label={{ lastDone: 'Last done', dueAt: 'Due at', airFilter: 'Air filter', oilFilter: 'Oil filter', fuelFilter: 'Fuel filter', litresUsed: 'Litres used' }[k]}>
                      <input className={cn(inputCls, 'border-line')} value={insp.reeferOilChange[k]} onChange={(e) => setInsp((x) => ({ ...x, reeferOilChange: { ...x.reeferOilChange, [k]: e.target.value } }))} />
                    </Field>
                  ))}
                </div>
              </fieldset>
              {checklist('exterior', 'Trailer exterior')}
              <fieldset>
                <Legend>Tire tread depth (32nds) · under {MIN_TREAD_32NDS} is highlighted</Legend>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                  {TIRE_POSITIONS.map((p) => {
                    const v = num(insp.treadDepth[p] ?? '')
                    const low = v != null && v < MIN_TREAD_32NDS
                    return (
                      <label key={p} className="space-y-0.5">
                        <span className="flex items-center justify-between text-[11px] font-medium text-fg-3">{p}<ConfidenceMark confidence={conf[`inspection.tread.${p}`] ?? null} /></span>
                        <input className={cn(cellCls, 'num text-right', confidenceTone(conf[`inspection.tread.${p}`]), low && 'border-error bg-error-bg text-error')} value={insp.treadDepth[p] ?? ''} onChange={(e) => setInsp((x) => ({ ...x, treadDepth: { ...x.treadDepth, [p]: e.target.value } }))} />
                      </label>
                    )
                  })}
                </div>
                <input className={cn(cellCls, 'mt-2')} placeholder="Tread comments" value={insp.treadComments} onChange={(e) => setInsp((x) => ({ ...x, treadComments: e.target.value }))} />
              </fieldset>
              <fieldset>
                <Legend>Brake thickness (32nds) and PSI · brakes under {MIN_BRAKE_32NDS} highlighted</Legend>
                <div className="grid grid-cols-[5rem_1fr_1fr] items-center gap-1.5 text-[12px]">
                  <span /><span className="text-[11px] font-medium text-fg-3">LHS</span><span className="text-[11px] font-medium text-fg-3">RHS</span>
                  {AXLES.map((a) => (
                    <BrakeRow key={a} axle={a} values={insp.brakes[a]} conf={conf} onChange={(side, v) => setInsp((x) => ({ ...x, brakes: { ...x.brakes, [a]: { ...x.brakes[a], [side]: v } } }))} />
                  ))}
                  <span className="capitalize">PSI</span>
                  {(['lhs', 'rhs'] as const).map((s) => (
                    <input key={s} className={cn(cellCls, 'num text-right', confidenceTone(conf[`inspection.psi.${s}`]))} value={insp.psi[s]} onChange={(e) => setInsp((x) => ({ ...x, psi: { ...x.psi, [s]: e.target.value } }))} aria-label={`PSI ${s.toUpperCase()}`} />
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-fg-3">Minimums are placeholders until the shop confirms its own.</p>
              </fieldset>
              {checklist('undercarriage', 'Trailer undercarriage')}
              <fieldset>
                <Legend>Parts used and comments</Legend>
                <Textarea label="Parts used (one per line)" value={insp.partsUsed.join('\n')} onChange={(e) => setInsp((x) => ({ ...x, partsUsed: e.target.value.split('\n') }))} />
                <div className="mt-2"><Textarea label="Comments" value={insp.comments} onChange={(e) => setInsp((x) => ({ ...x, comments: e.target.value }))} /></div>
              </fieldset>
              {errors.inspection && <p role="alert" className="text-[11.5px] text-error">{errors.inspection}</p>}
            </>
          )}
        </form>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-muted px-4 py-2.5">
        <span className="mr-auto text-xs text-fg-3">
          {dirtyCount ? <span className="text-accent">{dirtyCount} unsaved change(s)</span> : 'No changes'}
          <span className="hidden sm:inline"> · <Kbd>⌘</Kbd>+<Kbd>Enter</Kbd> approve & next</span>
        </span>
        {!approved && <Button size="sm" variant="ghost" onClick={() => setRejectOpen(true)}><ThumbsDown className="size-4" /> Reject</Button>}
        <Button size="sm" variant="secondary" disabled={!dirtyCount} loading={saving && !setStatus.isPending} onClick={async () => { setSaving(true); const ok = await saveChanges(); setSaving(false); if (ok) toast.success('Saved') }}>
          <Save className="size-4" /> Save
        </Button>
        {!approved && <Button size="sm" onClick={() => void approve()} loading={saving}><ThumbsUp className="size-4" /> Approve & next</Button>}
      </footer>
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title="Reject this work order?" description="The photo is kept and the reason is logged.">
          <div className="space-y-3">
            <Textarea label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. unreadable photo" autoFocus />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setRejectOpen(false)}>Cancel</Button>
              <Button size="sm" variant="danger" disabled={!reason.trim()} loading={reject.isPending} onClick={() => reject.mutate({ id: doc.id, reason }, { onSuccess: () => { setRejectOpen(false); toast('Work order rejected'); goNext() } })}>Reject</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function BrakeRow({ axle, values, conf, onChange }: { axle: string; values: { lhs: string; rhs: string }; conf: Record<string, number>; onChange: (side: 'lhs' | 'rhs', v: string) => void }) {
  return (
    <>
      <span className="capitalize">{axle}</span>
      {(['lhs', 'rhs'] as const).map((s) => {
        const v = num(values[s])
        const low = v != null && v < MIN_BRAKE_32NDS
        const key = `inspection.brakes.${axle}.${s}`
        return <input key={s} className={cn(cellCls, 'num text-right', confidenceTone(conf[key]), low && 'border-error bg-error-bg text-error')} value={values[s]} onChange={(e) => onChange(s, e.target.value)} aria-label={`Brake ${axle} ${s.toUpperCase()}`} title={conf[key] != null ? `Confidence ${Math.round(conf[key]! * 100)}%` : undefined} />
      })}
    </>
  )
}
