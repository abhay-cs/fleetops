import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, ChevronLeft, ChevronRight, Keyboard, Loader2, Radio, Save, ThumbsDown, ThumbsUp, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { toast } from 'sonner'
import type { DocumentDetail } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { Textarea } from '@/registry/components/textarea/textarea'
import { ReviewField } from '~/components/domain/ReviewField'
import { TripReviewForm } from '~/components/domain/TripReview'
import { WorkOrderReviewForm } from '~/components/domain/WorkOrderReview'
import { useRecordEditor } from '~/components/domain/useRecordEditor'
import { FlagChip } from '~/components/ops/FlagChip'
import { isFailed, LoadFailed, Loading, ReviewSkeleton } from '~/components/ops/Loading'
import { Kbd } from '~/components/ops/Page'
import { PhotoViewer } from '~/components/ops/PhotoViewer'
import { StatusPill } from '~/components/ops/StatusPill'
import { useDismissFlag, useDocument, useMechanics, useRejectDocument, useReverify, useSetReviewStatus, useUnitOptions, useUpload, useVendors } from '~/lib/queries'
import { purchaseOrderReviewLayout } from '~/modules/purchase-orders/review'
import { workOrderReviewLayout } from '~/modules/work-orders/review'

export const Route = createFileRoute('/review/$documentId')({ component: ReviewScreen })

const CHANNEL = { telegram: 'Telegram', web: 'Web upload', manual: 'Manual entry', excel_import: 'Excel import' }
const TYPE_LABEL = { work_order: 'Work order', purchase_order: 'Receipt', trip_sheet: 'Trip envelope', fuel_receipt: 'Fuel receipt' }

function ReviewScreen() {
  const { documentId } = Route.useParams()
  const doc = useDocument(documentId)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
        <Link to="/review" className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[13px] text-fg-2 hover:bg-muted hover:text-fg">
          <ArrowLeft className="size-4" /> Queue
        </Link>
        {doc.data && (
          <>
            <span className="text-fg-3">/</span>
            <span className="truncate text-[13px] font-medium">{doc.data.recordLabel ?? TYPE_LABEL[doc.data.docType]}</span>
            <StatusPill status={doc.data.status} />
            <span className="ml-auto hidden items-center gap-3 text-xs text-fg-3 md:flex">
              <span>{CHANNEL[doc.data.sourceChannel]}</span>
              {doc.data.submittedBy && <span>{doc.data.submittedBy}</span>}
              {doc.data.model && <span title="Extraction model">{doc.data.model}</span>}
            </span>
            <nav className="ml-auto flex items-center md:ml-2" aria-label="Queue navigation">
              <NavLink id={doc.data.prevId} label="Previous document"><ChevronLeft className="size-4" /></NavLink>
              <NavLink id={doc.data.nextId} label="Next document"><ChevronRight className="size-4" /></NavLink>
            </nav>
          </>
        )}
      </div>
      {isFailed(doc) ? (
        <div className="p-6"><LoadFailed query={doc} what="document" record className="rounded-panel border border-line bg-surface" /></div>
      ) : !doc.data ? (
        <Loading label="Loading document" retrying={doc.failureCount > 0 && doc.isFetching} className="flex min-h-0 flex-1 flex-col">
          <ReviewSkeleton />
        </Loading>
      ) : (
        <div className="fleet-reveal grid min-h-0 flex-1 grid-rows-[minmax(18rem,45vh)_1fr] gap-3 p-3 sm:p-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(26rem,1fr)] lg:grid-rows-1">
          {doc.data.backImageUrl ? <EnvelopePhotos front={doc.data.imageUrl} back={doc.data.backImageUrl} label={doc.data.recordLabel ?? 'trip envelope'} /> : <PhotoViewer src={doc.data.imageUrl} alt={`Photo of ${doc.data.recordLabel ?? 'document'}`} className="min-h-0" />}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-panel border border-line bg-surface">
            {doc.data.duplicateOf && <DuplicateBanner key={doc.data.id} doc={doc.data} />}
            {doc.data.heldReason === 'monthly_limit' ? (
              <HeldForLimit />
            ) : doc.data.status === 'received' || doc.data.status === 'extracting' ? (
              <Processing status={doc.data.status} />
            ) : doc.data.status === 'failed' ? (
              <Failed doc={doc.data} />
            ) : doc.data.recordTable === 'trips' && doc.data.trip ? (
              <TripReviewForm key={doc.data.id} doc={doc.data} trip={doc.data.trip} />
            ) : doc.data.workOrder && doc.data.workOrder.template !== 'legacy' ? (
              <WorkOrderReviewForm key={doc.data.id} doc={doc.data} wo={doc.data.workOrder} />
            ) : (
              <ReviewForm key={doc.data.id} doc={doc.data} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** A trip envelope is two photos: the front (trip, fuel) and the back (stops, trailers, expenses). F / B switch. */
function EnvelopePhotos({ front, back, label }: { front: string | null; back: string; label: string }) {
  const [side, setSide] = useState<'front' | 'back'>('front')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
      if (e.key === 'f' || e.key === 'F') setSide('front')
      if (e.key === 'b' || e.key === 'B') setSide('back')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="relative flex min-h-0 flex-col">
      <div className="absolute top-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-surface/90 p-0.5 shadow-sm backdrop-blur">
        <SegmentedControl label="Envelope side" value={side} onValueChange={(v) => setSide(v as 'front' | 'back')} options={[{ value: 'front', label: 'Front · F' }, { value: 'back', label: 'Back · B' }]} />
      </div>
      <PhotoViewer key={side} src={side === 'front' ? front : back} alt={`${side === 'front' ? 'Front' : 'Back'} of ${label}`} className="min-h-0 flex-1" />
    </div>
  )
}

function NavLink({ id, label, children }: { id: string | null; label: string; children: React.ReactNode }) {
  if (!id) return <span className="grid size-7 place-items-center text-fg-3 opacity-40">{children}</span>
  return (
    <Link to="/review/$documentId" params={{ documentId: id }} className="grid size-7 place-items-center rounded hover:bg-muted" aria-label={label} title={label}>
      {children}
    </Link>
  )
}

function Processing({ status }: { status: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <Loader2 className="size-6 animate-spin text-accent" />
      <p className="font-medium">{status === 'received' ? 'Queued for extraction' : 'Reading the photo…'}</p>
      <p className="max-w-xs text-xs text-fg-3">The fields appear here automatically when extraction finishes. Arithmetic, dates and currency are handled in code, not by the model.</p>
    </div>
  )
}

/** The same paper sent twice: open the original, reject this copy, or clear the flag if it's a different sheet. */
function DuplicateBanner({ doc }: { doc: DocumentDetail }) {
  const reject = useRejectDocument()
  const dismiss = useDismissFlag()
  const navigate = useNavigate()
  const dup = doc.duplicateOf!
  const flag = doc.flags.find((f) => f.rule === 'possible_duplicate')
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-error/30 bg-error-bg/50 px-4 py-2.5 text-xs">
      <TriangleAlert className="size-4 shrink-0 text-error" />
      <span className="min-w-0 flex-1 text-fg">
        <span className="font-medium">Possible duplicate</span> of {dup.label}.{' '}
        {dup.documentId && (
          <Link to="/review/$documentId" params={{ documentId: dup.documentId }} className="text-accent hover:underline">
            Open the original
          </Link>
        )}
      </span>
      <Button
        size="sm"
        variant="danger"
        loading={reject.isPending}
        onClick={() =>
          reject.mutate(
            { id: doc.id, reason: `Duplicate of ${dup.label}` },
            {
              onSuccess: () => {
                toast('Rejected as a duplicate', { description: 'The photo is kept and linked to the original.' })
                if (doc.nextId && doc.nextId !== doc.id) void navigate({ to: '/review/$documentId', params: { documentId: doc.nextId } })
                else void navigate({ to: '/review' })
              },
            },
          )
        }
      >
        Reject as duplicate
      </Button>
      {flag && (
        <Button size="sm" variant="secondary" loading={dismiss.isPending} onClick={() => dismiss.mutate(flag.id, { onSuccess: () => toast('Kept: not a duplicate') })}>
          Not a duplicate
        </Button>
      )}
    </div>
  )
}

function HeldForLimit() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <TriangleAlert className="size-6 text-review" />
      <p className="font-medium">Not read: this month's scan limit is used up</p>
      <p className="max-w-sm text-xs text-fg-3">
        The photo is saved. It will be read when the month resets, or sooner if the limit is raised. To record it now, type it in from the photo (Add document → Type it in).
      </p>
      <Link to="/settings" className="text-xs text-accent hover:underline">See scans used in Settings</Link>
    </div>
  )
}

function Failed({ doc }: { doc: DocumentDetail }) {
  const upload = useUpload()
  const navigate = useNavigate()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <TriangleAlert className="size-6 text-error" />
      <div>
        <p className="font-medium">Extraction failed</p>
        <p className="mt-1 max-w-sm text-xs text-fg-2">{doc.flags[0]?.detail ?? 'The model could not read this photo.'}</p>
      </div>
      <Button
        size="sm"
        loading={upload.isPending}
        onClick={async () => {
          const d = await upload.mutateAsync({ docType: doc.docType, file: null, manual: true })
          void navigate({ to: '/review/$documentId', params: { documentId: d.id } })
        }}
      >
        <Keyboard className="size-4" /> Enter it manually
      </Button>
    </div>
  )
}

function ReviewForm({ doc }: { doc: DocumentDetail }) {
  const navigate = useNavigate()
  const table = doc.recordTable === 'purchase_orders' ? 'purchase-orders' : 'work-orders'
  const layout = doc.docType === 'purchase_order' ? purchaseOrderReviewLayout : workOrderReviewLayout
  const editor = useRecordEditor(table)
  const setStatus = useSetReviewStatus(table)
  const reject = useRejectDocument()
  const reverify = useReverify()
  const units = useUnitOptions()
  const vendors = useVendors()
  const mechanics = useMechanics()

  const initial = useMemo(() => Object.fromEntries(doc.fields.map((f) => [f.key, f.value])), [doc.fields])
  const [values, setValues] = useState<Record<string, string>>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')

  const fieldByKey = useMemo(() => new Map(doc.fields.map((f) => [f.key, f])), [doc.fields])
  const dirty = doc.fields.filter((f) => (values[f.key] ?? '') !== f.value)
  const recordFlags = doc.flags.filter((f) => !f.field || !fieldByKey.has(f.field))
  const approved = doc.status === 'approved'

  const saveChanges = useCallback(async () => {
    if (!doc.recordId) return false
    const nextErrors: Record<string, string> = {}
    // amount before currency so a USD change converts the new amount
    for (const f of [...dirty].sort((a) => (a.key === 'currency' ? 1 : -1))) {
      try {
        await editor.save(doc.recordId, f.key, values[f.key] ?? '', f.value, { silent: true })
      } catch (err) {
        nextErrors[f.key] = err instanceof Error ? err.message : 'Could not save'
      }
    }
    setErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }, [dirty, doc.recordId, editor, values])

  const goNext = useCallback(() => {
    if (doc.nextId && doc.nextId !== doc.id) void navigate({ to: '/review/$documentId', params: { documentId: doc.nextId } })
    else void navigate({ to: '/review' })
  }, [doc.id, doc.nextId, navigate])

  const approve = useCallback(async () => {
    if (!doc.recordId || saving) return
    setSaving(true)
    try {
      if (doc.recordTable === 'work_orders' && !(values.openedOn ?? '').trim()) {
        setErrors((s) => ({ ...s, openedOn: 'A date is required. Use the day the work was done.' }))
        toast.error('Add a date first')
        return
      }
      if (!(await saveChanges())) {
        toast.error('Fix the highlighted fields first')
        return
      }
      // Odometer, date or unit changed: check against Samsara again before approving (error flags block approval).
      if (doc.recordTable === 'work_orders' && dirty.some((f) => ['odometer', 'openedOn', 'units'].includes(f.key))) {
        const { findings } = await reverify.mutateAsync({ table: 'work_orders', id: doc.recordId })
        if ((findings as { severity: string }[]).some((f) => f.severity === 'error')) {
          toast.error('Samsara disagrees with this odometer', { description: 'See the flag on the odometer field.' })
          return
        }
      }
      await setStatus.mutateAsync({ ids: [doc.recordId], status: 'approved' })
      toast.success(`${doc.recordLabel ?? 'Record'} approved`, { description: dirty.length ? `${dirty.length} correction(s) logged` : 'No corrections needed' })
      goNext()
    } catch (err) {
      toast.error('Not approved yet', { description: err instanceof Error ? err.message : undefined })
    } finally {
      setSaving(false)
    }
  }, [doc.recordId, doc.recordTable, doc.recordLabel, saving, saveChanges, setStatus, reverify, dirty, goNext, values.openedOn])

  const saveDraft = async () => {
    setSaving(true)
    const ok = await saveChanges()
    setSaving(false)
    if (ok) toast.success('Saved', { description: `${dirty.length} field(s) updated; still in the queue.` })
  }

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

  // "By" suggests in-house mechanics first, then outside shops.
  const vendorNames = vendors.data && [...(mechanics.data ?? []).filter((m) => m.status === 'active').map((m) => m.name), ...vendors.data.map((v) => v.canonicalName)]

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {recordFlags.length > 0 && (
          <div className="space-y-2 border-b border-line-subtle bg-error-bg/40 px-4 py-3">
            {recordFlags.map((f) => (
              <div key={f.id} className="flex flex-wrap items-center gap-2 text-xs">
                <FlagChip rule={f.rule} severity={f.severity} />
                <span className="text-fg-2">{f.detail}</span>
              </div>
            ))}
          </div>
        )}
        <form
          className="space-y-5 p-4"
          onSubmit={(e) => {
            e.preventDefault()
            void approve()
          }}
        >
          {layout.map((section) => (
            <fieldset key={section.title} className="space-y-3">
              <legend className="mb-2 text-[11px] font-semibold tracking-wider text-fg-3 uppercase">{section.title}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {section.fields.map((fd) => {
                  const field = fieldByKey.get(fd.key)
                  if (!field) return null
                  return (
                    <ReviewField
                      key={fd.key}
                      field={field}
                      wide={fd.wide}
                      value={values[fd.key] ?? ''}
                      onChange={(v) => {
                        setValues((s) => ({ ...s, [fd.key]: v }))
                        if (errors[fd.key]) setErrors((s) => ({ ...s, [fd.key]: '' }))
                      }}
                      flags={doc.flags.filter((f) => f.field === fd.key)}
                      error={errors[fd.key] || undefined}
                      units={units.data}
                      vendors={vendorNames}
                    />
                  )
                })}
              </div>
            </fieldset>
          ))}
        </form>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-muted px-4 py-2.5">
        <span className="mr-auto text-xs text-fg-3">
          {dirty.length ? <span className="text-accent">{dirty.length} unsaved change(s)</span> : 'No changes'}
          <span className="hidden sm:inline"> · <Kbd>⌘</Kbd>+<Kbd>Enter</Kbd> approve & next</span>
        </span>
        {doc.recordTable === 'work_orders' && doc.recordId && (
          <Button
            size="sm"
            variant="ghost"
            loading={reverify.isPending}
            title="Compare the odometer with Samsara's readings for that day"
            onClick={() =>
              reverify.mutate(
                { table: 'work_orders', id: doc.recordId! },
                { onSuccess: (r) => (r.findings.length ? toast.warning(`${r.findings.length} Samsara check(s) need a look`) : toast.success('Matches Samsara')) },
              )
            }
          >
            <Radio className="size-4" /> Check with Samsara
          </Button>
        )}
        {!approved && (
          <Button size="sm" variant="ghost" onClick={() => setRejectOpen(true)}>
            <ThumbsDown className="size-4" /> Reject
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={() => void saveDraft()} disabled={!dirty.length} loading={saving && !setStatus.isPending}>
          <Save className="size-4" /> Save
        </Button>
        {!approved && (
          <Button size="sm" onClick={() => void approve()} loading={saving}>
            <ThumbsUp className="size-4" /> Approve & next
          </Button>
        )}
      </footer>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title="Reject this document?" description="The photo is kept and the reason is logged. Use this for duplicates, wrong document type or unreadable photos.">
          <div className="space-y-3">
            <Textarea label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. duplicate of WO 44" autoFocus />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setRejectOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={!reason.trim()}
                loading={reject.isPending}
                onClick={() =>
                  reject.mutate(
                    { id: doc.id, reason },
                    {
                      onSuccess: () => {
                        setRejectOpen(false)
                        toast('Document rejected')
                        goNext()
                      },
                    },
                  )
                }
              >
                Reject
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
