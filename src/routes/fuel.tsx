import { createFileRoute } from '@tanstack/react-router'
import { ArrowRightLeft, Ban, CircleSlash, FileSpreadsheet, Inbox, MailCheck, Plus, RotateCcw, Trash2, Upload } from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { formatLitres, formatMinor, isoDate } from '@shared/format'
import type { FuelCardRow, FuelCheck, FuelPurchase, FuelUploadResult } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { DropdownMenu } from '@/registry/components/dropdown-menu/dropdown-menu'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { SearchField } from '@/registry/components/search-field/search-field'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { ago } from '~/components/domain/UnitTelematics'
import { DataGrid } from '~/components/ops/DataGrid'
import { EntityPicker, type EntityGroup } from '~/components/ops/EntityPicker'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader, Panel } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { inputCls } from '~/components/domain/ReviewField'
import { useAddFuelCard, useCancelFuelCard, useDeleteFuelCard, useFuelCards, useFuelPurchases, useFuelStatus, useSetFuelCard, useUnitOptions, useUploadFuel } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { CHECK_LABEL, fuelColumns } from '~/modules/trips/fuel'

const search = z.object({
  check: z.enum(['all', 'issues', 'matched', 'no_unit', 'no_trip_line', 'far_from_truck', 'duplicate']).optional().catch(undefined),
  view: z.enum(['purchases', 'cards']).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/fuel')({ validateSearch: search, component: FuelPage })

const EMPTY: FuelPurchase[] = []

function FuelPage() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const f = useGlobalFilters()
  const check = s.check ?? 'all'
  const view = s.view ?? 'purchases'
  const purchases = useFuelPurchases(check as FuelCheck | 'issues' | 'all')
  const status = useFuelStatus()
  const cards = useFuelCards()
  const q = s.q ?? ''
  const [uploadOpen, setUploadOpen] = useState(false)
  const columns = useMemo(() => fuelColumns(f.cur), [f.cur])
  const issues = status.data ? Object.entries(status.data.issues).filter(([k]) => k !== 'matched' && k !== 'no_trip').reduce((n, [, v]) => n + v, 0) : 0
  const noTruck = cards.data?.filter((c) => !c.unit).length ?? 0

  return (
    <Page fill>
      <PageHeader
        title="Fuel purchases"
        description="Petro-Pass purchase files (the weekly file, or the Purchase Details by Card report for any dates). Every purchase is saved as it comes; when a trip sheet is reviewed it picks up its truck's purchases for the trip dates. Fuel costs in reports come from here."
        actions={
          <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
            <Upload className="size-3.5" /> Upload purchases
          </Button>
        }
      />
      <SyncCard onUpload={() => setUploadOpen(true)} />
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          label="View"
          value={view}
          onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, view: v === 'purchases' ? undefined : (v as 'cards') }), replace: true })}
          options={[
            { value: 'purchases', label: 'Purchases' },
            { value: 'cards', label: 'Cards', accessory: noTruck ? <span className="ml-1 text-[11px] text-review tabular">{noTruck} no truck</span> : undefined },
          ]}
        />
        {view === 'purchases' && (
          <>
            <div className="w-full sm:w-72 [&_label]:sr-only">
              <SearchField
                label="Search purchases"
                placeholder="Truck, station, city…"
                value={q}
                onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, q: v || undefined }), replace: true })}
              />
            </div>
            <SegmentedControl
              label="Check"
              value={check}
              onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, check: v === 'all' ? undefined : (v as z.infer<typeof search>['check']) }), replace: true })}
              options={[
                { value: 'all', label: 'All' },
                { value: 'issues', label: 'Needs a look', accessory: issues ? <span className="ml-1 text-[11px] opacity-60 tabular">{issues}</span> : undefined },
                { value: 'no_unit', label: CHECK_LABEL.no_unit },
                { value: 'no_trip_line', label: CHECK_LABEL.no_trip_line },
                { value: 'far_from_truck', label: CHECK_LABEL.far_from_truck },
                { value: 'duplicate', label: CHECK_LABEL.duplicate },
              ]}
            />
          </>
        )}
      </div>
      {view === 'cards' ? (
        <CardList cards={cards} />
      ) : isFailed(purchases) ? (
        <LoadFailed query={purchases} what="fuel purchases" className="rounded-panel border border-line bg-surface" />
      ) : (
        <DataGrid
          ariaLabel="Petro-Pass purchases"
          exportName={`petro-pass_${f.from}_${f.to}`}
          rows={purchases.data ?? EMPTY}
          columns={columns}
          getRowId={(p) => p.id}
          search={q}
          focusRowId={s.focus}
          loading={isWaiting(purchases)}
          totalsLabel="Total"
          empty={<EmptyState title="No purchases" description="Nothing in this date range and filter. Upload a Petro-Pass purchases file to add purchases." />}
        />
      )}
      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} onCards={() => void navigate({ search: (prev) => ({ ...prev, view: 'cards' }), replace: true })} />
    </Page>
  )
}

/** "Last upload": when the last file was saved and what it held. The file comes weekly. */
function SyncCard({ onUpload }: { onUpload: () => void }) {
  const status = useFuelStatus()
  const d = status.data
  if (!d) return <div className="h-[74px] rounded-panel border border-line bg-surface" />
  const weekly = d.weekly === true
  const warn = weekly ? 8 : 1
  const bad = weekly ? 14 : 3
  const tone = d.staleDays > bad ? 'error' : d.staleDays > warn ? 'review' : 'approved'
  const last = d.reports.find((r) => r.status === 'ok') ?? d.reports[0]
  const Icon = weekly ? FileSpreadsheet : MailCheck
  const unit = weekly ? 'days' : 'business days'
  return (
    <Panel bodyClassName="flex flex-wrap items-center gap-x-6 gap-y-2 p-3">
      <span className={cn('grid size-9 place-items-center rounded-full', tone === 'approved' ? 'bg-approved-bg text-approved' : tone === 'review' ? 'bg-review-bg text-review' : 'bg-error-bg text-error')}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0">
        <p className="text-[13px] font-medium">
          {last ? `Last ${weekly ? 'upload' : 'report'} ${ago(last.receivedAt)}` : weekly ? 'No file uploaded yet' : 'No report yet'}
          {last && d.staleDays > warn && <span className={cn('ml-2 text-xs', tone === 'error' ? 'text-error' : 'text-review')}>· {d.staleDays} {unit} ago</span>}
        </p>
        <p className="truncate text-xs text-fg-3">
          {last
            ? `${last.filename}${last.periodFrom ? ` · ${last.periodFrom} to ${last.periodTo}` : ''} · ${last.rows} purchases${last.added != null ? ` · ${last.added} new` : ''}${last.duplicates ? ` · ${last.duplicates} already saved` : ''}`
            : weekly
              ? 'Upload a Petro-Pass purchases file (Excel, CSV or PDF).'
              : 'Reports arrive by email each business day.'}
        </p>
      </div>
      {d.inbox ? (
        <div className="ml-auto flex items-center gap-2 text-xs text-fg-2">
          <Inbox className="size-3.5 text-fg-3" />
          Petro-Pass sends to <span className="num rounded bg-muted px-1.5 py-0.5">{d.inbox}</span>
        </div>
      ) : (
        <Button type="button" size="sm" variant="secondary" className="ml-auto" onClick={onUpload}>
          Upload file
        </Button>
      )}
    </Panel>
  )
}

// ------------------------------------------------------------------ the card list

/** Which truck each fuel card is in. The file names the card, never the truck; add a card once and every file after knows it. */
function CardList({ cards }: { cards: ReturnType<typeof useFuelCards> }) {
  const units = useUnitOptions()
  const set = useSetFuelCard()
  const [adding, setAdding] = useState(false)
  const [moving, setMoving] = useState<{ card: FuelCardRow; unitId: string | null } | null>(null)
  const [cancelling, setCancelling] = useState<FuelCardRow | null>(null)
  const [deleting, setDeleting] = useState<FuelCardRow | null>(null)
  const [showCancelled, setShowCancelled] = useState(false)
  const reactivate = useCancelFuelCard()
  const groups = useMemo<EntityGroup[]>(() => {
    const all = units.data ?? []
    const mk = (kind: 'truck' | 'trailer') => all.filter((u) => u.kind === kind).map((u) => ({ value: u.id, label: u.unitNumber, keywords: [u.unitNumber] }))
    return [
      { heading: 'Trucks', options: mk('truck') },
      { heading: 'Trailers', options: mk('trailer') },
    ].filter((g) => g.options.length)
  }, [units.data])

  if (isFailed(cards)) return <LoadFailed query={cards} what="fuel cards" className="rounded-panel border border-line bg-surface" />
  const all: FuelCardRow[] = cards.data ?? []
  const cancelledCount = all.filter((c) => c.cancelledOn).length
  const rows = showCancelled ? all : all.filter((c) => !c.cancelledOn)

  const setUnit = (card: FuelCardRow, unitId: string | null, from: string | null = null) =>
    set.mutate(
      { card: card.card, unitId, from },
      {
        onSuccess: (r) => {
          setMoving(null)
          toast.success(r.unit ? `Card ${card.card} is in ${r.unit.unitNumber}${r.updated ? ` · ${r.updated} purchase${r.updated === 1 ? '' : 's'} updated` : ''}` : `Card ${card.card} has no truck now`)
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : 'Could not save that'),
      },
    )
  // A card with no truck takes one straight away; moving a card that already has one asks from which day.
  const pick = (card: FuelCardRow, unitId: string) => (card.unit && card.unit.id !== unitId ? setMoving({ card, unitId }) : setUnit(card, unitId))

  return (
    <Panel
      title="Fuel cards"
      description="Pick the truck each card is in. Purchases on a card with no truck are still saved; they fill in as soon as the card is added."
      bodyClassName="p-0"
      action={
        <div className="flex items-center gap-2">
          {cancelledCount > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setShowCancelled((v) => !v)}>
              {showCancelled ? 'Hide cancelled' : `Show cancelled (${cancelledCount})`}
            </Button>
          )}
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add card
          </Button>
        </div>
      }
    >
      {!all.length && !isWaiting(cards) ? (
        <EmptyState title="No cards yet" description="Add a card here, or upload a Petro-Pass file: every card it names is listed." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-[13px]">
            <thead className="bg-muted text-left text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase">
              <tr>
                <th className="px-4 py-2">Card</th>
                <th className="px-4 py-2">Truck</th>
                <th className="px-4 py-2 text-right">Purchases</th>
                <th className="px-4 py-2 text-right">Litres</th>
                <th className="px-4 py-2 text-right">Spent (CAD)</th>
                <th className="px-4 py-2">Last purchase</th>
                <th className="px-4 py-2" aria-label="Actions" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {rows.map((c) => (
                <tr key={c.card} className={cn(c.cancelledOn && 'text-fg-3')}>
                  <td className="px-4 py-1.5">
                    <span className="num font-medium">{c.card}</span>
                    {c.cancelledOn && <span className="ml-2 rounded-full bg-error-bg px-2 py-0.5 text-[11px] font-medium text-error">Cancelled {c.cancelledOn}</span>}
                    {c.note && <span className="block text-[11.5px] text-fg-3">{c.note}</span>}
                  </td>
                  <td className="w-56 px-4 py-1.5">
                    <EntityPicker value={c.unit?.id ?? null} selectedLabel={c.unit?.unitNumber} groups={groups} placeholder="Truck not set…" className="num" onChange={(id) => id && pick(c, id)} />
                  </td>
                  <td className="num px-4 py-1.5 text-right">{c.purchases}</td>
                  <td className="num px-4 py-1.5 text-right">{formatLitres(c.litres)}</td>
                  <td className="num px-4 py-1.5 text-right">{formatMinor(c.cadMinor)}</td>
                  <td className="num px-4 py-1.5 text-fg-2">{c.lastOn ?? '—'}</td>
                  <td className="px-2 py-1.5 text-right">
                    <DropdownMenu
                      label="Manage"
                      items={[
                        { label: 'Move to another truck…', icon: <ArrowRightLeft className="size-3.5" />, disabled: !c.unit, onSelect: () => setMoving({ card: c, unitId: null }) },
                        { label: 'No truck', icon: <CircleSlash className="size-3.5" />, disabled: !c.unit, onSelect: () => setUnit(c, null) },
                        c.cancelledOn
                          ? {
                              label: 'Reactivate card',
                              icon: <RotateCcw className="size-3.5" />,
                              separatorBefore: true,
                              onSelect: () =>
                                reactivate.mutate({ card: c.card, on: null }, { onSuccess: () => toast.success(`Card ${c.card} is active again`), onError: (e) => toast.error(e.message) }),
                            }
                          : { label: 'Cancel card…', icon: <Ban className="size-3.5" />, separatorBefore: true, onSelect: () => setCancelling(c) },
                        { label: c.purchases ? 'Delete (only without purchases)' : 'Delete card', icon: <Trash2 className="size-3.5" />, destructive: true, disabled: c.purchases > 0, onSelect: () => setDeleting(c) },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddCardDialog open={adding} onOpenChange={setAdding} groups={groups} />
      <MoveCardDialog move={moving} groups={groups} saving={set.isPending} onClose={() => setMoving(null)} onSave={(card, unitId, from) => setUnit(card, unitId, from)} />
      <CancelCardDialog card={cancelling} onClose={() => setCancelling(null)} />
      <DeleteCardDialog card={deleting} onClose={() => setDeleting(null)} />
    </Panel>
  )
}

const today = () => isoDate(new Date())

function AddCardDialog({ open, onOpenChange, groups }: { open: boolean; onOpenChange: (open: boolean) => void; groups: EntityGroup[] }) {
  const add = useAddFuelCard()
  const [card, setCard] = useState('')
  const [unitId, setUnitId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const ids = { card: useId(), unit: useId(), note: useId() }
  const close = () => {
    onOpenChange(false)
    setCard('')
    setUnitId(null)
    setNote('')
  }
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent title="Add a fuel card" description="Type the number as printed on the card. Purchases on it go to the truck you pick here." className="w-[min(28rem,calc(100vw-2rem))]">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!card.trim()) return
            add.mutate(
              { card, unitId, note: note.trim() || null },
              { onSuccess: (r) => { toast.success(`Card ${r.card} added${r.unit ? ` to ${r.unit.unitNumber}` : ''}`); close() }, onError: (err) => toast.error('Couldn’t add the card', { description: err.message }) },
            )
          }}
        >
          <label htmlFor={ids.card} className="grid gap-2 text-sm font-medium">
            Card number
            <input id={ids.card} autoFocus autoComplete="off" inputMode="numeric" className={cn(inputCls, 'num border-line font-normal')} placeholder="e.g. 0017" value={card} onChange={(e) => setCard(e.target.value)} />
          </label>
          <div className="grid gap-2 text-sm font-medium">
            <span id={ids.unit}>Truck (or trailer, for a reefer card)</span>
            <EntityPicker value={unitId} groups={groups} placeholder="Not in a truck yet…" className="num" onChange={(id) => setUnitId(id)} />
          </div>
          <label htmlFor={ids.note} className="grid gap-2 text-sm font-medium">
            Note (optional)
            <input id={ids.note} autoComplete="off" className={cn(inputCls, 'border-line font-normal')} placeholder="e.g. spare card in the office" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!card.trim()} loading={add.isPending}>
              <Plus className="size-4" /> Add card
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Move a card to another truck from a day: purchases on or after it go to the new truck, earlier ones stay. */
function MoveCardDialog({ move, groups, saving, onClose, onSave }: { move: { card: FuelCardRow; unitId: string | null } | null; groups: EntityGroup[]; saving: boolean; onClose: () => void; onSave: (card: FuelCardRow, unitId: string, from: string) => void }) {
  const [unitId, setUnitId] = useState<string | null>(null)
  const [from, setFrom] = useState(today)
  const [shownFor, setShownFor] = useState<typeof move>(null)
  if (move !== shownFor) {
    setShownFor(move)
    setUnitId(move?.unitId ?? null)
    setFrom(today())
  }
  const c = move?.card
  const target = groups.flatMap((g) => g.options).find((o) => o.value === unitId)?.label
  return (
    <Dialog open={!!move} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={c ? `Move card ${c.card}` : 'Move card'} description={c?.unit ? `It’s in ${c.unit.unitNumber} now.` : undefined} className="w-[min(28rem,calc(100vw-2rem))]">
        {c && (
          <div className="grid gap-4">
            <div className="grid gap-2 text-sm font-medium">
              New truck
              <EntityPicker value={unitId} groups={groups} placeholder="Pick the truck…" className="num" onChange={(id) => setUnitId(id)} />
            </div>
            <label className="grid gap-2 text-sm font-medium">
              In the new truck from
              <input type="date" max={today()} className={cn(inputCls, 'num border-line font-normal')} value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <p className="text-[12.5px] text-fg-2">
              Purchases on card {c.card} from {from || '…'} on go to {target ?? 'the new truck'}, including any already matched to a trip; earlier ones stay with {c.unit?.unitNumber}.
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button size="sm" disabled={!unitId || !from || unitId === c.unit?.id} loading={saving} onClick={() => unitId && onSave(c, unitId, from)}>
                <ArrowRightLeft className="size-4" /> Move card
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Cancel a lost or replaced card: purchases on or after the day are flagged, now and in later files. */
function CancelCardDialog({ card, onClose }: { card: FuelCardRow | null; onClose: () => void }) {
  const cancel = useCancelFuelCard()
  const [on, setOn] = useState(today)
  const [shownFor, setShownFor] = useState<FuelCardRow | null>(null)
  if (card !== shownFor) {
    setShownFor(card)
    setOn(today())
  }
  return (
    <Dialog open={!!card} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={card ? `Cancel card ${card.card}?` : 'Cancel card'} description="For a lost, stolen or replaced card. It stays on the list for its purchases, hidden unless you show cancelled cards." className="w-[min(28rem,calc(100vw-2rem))]">
        {card && (
          <div className="grid gap-4">
            <label className="grid gap-2 text-sm font-medium">
              Cancelled on
              <input type="date" max={today()} className={cn(inputCls, 'num border-line font-normal')} value={on} onChange={(e) => setOn(e.target.value)} />
            </label>
            <p className="text-[12.5px] text-fg-2">Any purchase on this card on or after that day is flagged “Bought on a cancelled card”, including ones in files uploaded later.</p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={onClose}>Keep card</Button>
              <Button
                size="sm"
                variant="danger"
                disabled={!on}
                loading={cancel.isPending}
                onClick={() =>
                  cancel.mutate(
                    { card: card.card, on },
                    {
                      onSuccess: (r) => {
                        toast.success(`Card ${card.card} cancelled from ${on}`, { description: r.flagged ? `${r.flagged} purchase${r.flagged === 1 ? '' : 's'} on or after that day flagged.` : undefined })
                        onClose()
                      },
                      onError: (e) => toast.error(e.message),
                    },
                  )
                }
              >
                <Ban className="size-4" /> Cancel card
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function DeleteCardDialog({ card, onClose }: { card: FuelCardRow | null; onClose: () => void }) {
  const remove = useDeleteFuelCard()
  return (
    <Dialog open={!!card} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={card ? `Delete card ${card.card}?` : 'Delete card'} description="For a card added by mistake. It has no purchases, so nothing else changes." className="w-[min(28rem,calc(100vw-2rem))]">
        {card && (
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button
              size="sm"
              variant="danger"
              loading={remove.isPending}
              onClick={() => remove.mutate(card.card, { onSuccess: () => { toast.success(`Card ${card.card} deleted`); onClose() }, onError: (e) => { toast.error('Couldn’t delete', { description: e.message }); onClose() } })}
            >
              <Trash2 className="size-4" /> Delete {card.card}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------ upload

const STATUS_LABEL: Record<FuelUploadResult['status'], string> = {
  applied: 'Saved',
  skipped: 'Already uploaded',
  empty: 'No purchases',
  failed: 'Not saved',
}

function UploadDialog({ open, onOpenChange, onCards }: { open: boolean; onOpenChange: (open: boolean) => void; onCards: () => void }) {
  const upload = useUploadFuel()
  const input = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [results, setResults] = useState<FuelUploadResult[] | null>(null)

  const add = (list: FileList | File[] | null) => {
    if (!list) return
    const next = [...files]
    for (const file of list) if (!next.some((x) => x.name === file.name && x.size === file.size)) next.push(file)
    setFiles(next)
    setResults(null)
  }

  const submit = () => {
    if (!files.length) return
    upload.mutate(files, {
      onSuccess: (res) => {
        setResults(res.files)
        const added = res.files.reduce((n, r) => n + r.newCount, 0)
        toast.success(added ? `Saved ${added} new purchase${added === 1 ? '' : 's'}` : 'Nothing new in that file')
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : 'Upload failed'),
    })
  }

  const noTruck = results?.reduce((n, r) => n + r.unassignedCount, 0) ?? 0
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setFiles([])
          setResults(null)
        }
        onOpenChange(next)
      }}
    >
      <DialogContent title="Upload a purchases file" description="The Petro-Pass weekly file or the Purchase Details by Card report, for any dates. Purchases already saved from an earlier file are skipped, so overlapping dates are fine." style={{ width: 'min(36rem, calc(100vw - 2rem))' }}>
        <div
          className="mt-3 rounded-panel border border-dashed border-line bg-muted/40 px-4 py-6 text-center"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            add(e.dataTransfer.files)
          }}
        >
          <p className="text-sm text-fg">Drop the file here</p>
          <p className="mt-1 text-xs text-fg-3">.xlsx, .csv or .pdf. Nothing waits for approval; the purchases are saved straight away.</p>
          <Button type="button" size="sm" variant="secondary" className="mt-3" onClick={() => input.current?.click()}>
            Choose file
          </Button>
          <input
            ref={input}
            type="file"
            accept=".xlsx,.csv,.pdf,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            multiple
            className="sr-only"
            onChange={(e) => {
              add(e.target.files)
              e.target.value = ''
            }}
          />
        </div>
        {files.length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {files.map((file) => {
              const r = results?.find((x) => x.filename === file.name)
              return (
                <li key={`${file.name}-${file.size}`} className="rounded-lg px-1 py-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate">{file.name}</span>
                    <span className={cn('shrink-0 text-xs', r?.status === 'failed' || r?.status === 'empty' ? 'text-error' : 'text-fg-3')}>
                      {r ? STATUS_LABEL[r.status] : upload.isPending ? 'Saving…' : 'Ready'}
                    </span>
                  </div>
                  {r && (
                    <p className="mt-0.5 text-xs text-fg-3">
                      {r.error ?? `${r.newCount} new · ${r.duplicateCount} already saved${r.periodFrom ? ` · ${r.periodFrom} to ${r.periodTo}` : ''}`}
                    </p>
                  )}
                  {r?.problems.map((p) => (
                    <p key={p} className="mt-0.5 text-xs text-review">
                      {p}
                    </p>
                  ))}
                  {r && r.notFuel.length > 0 && (
                    <p className="mt-0.5 text-xs text-fg-3">
                      Not fuel, not saved: {r.notFuel.join('; ')}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {noTruck > 0 && (
          <p className="mt-3 rounded-lg bg-review-bg px-3 py-2 text-xs text-review">
            {noTruck} new purchase{noTruck === 1 ? ' is' : 's are'} on a card with no truck yet. They are saved, and fill in once the card is added on the{' '}
            <button type="button" className="underline" onClick={() => { onOpenChange(false); onCards() }}>
              Cards tab
            </button>
            .
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button type="button" size="sm" loading={upload.isPending} disabled={!files.length || upload.isPending} onClick={submit}>
            Save purchases
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
