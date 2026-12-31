import { createFileRoute, Link } from '@tanstack/react-router'
import { AlertTriangle, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { daysBetween, formatInt, formatMinor, isoDate } from '@shared/format'
import type { Unit, UnitLive } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { SearchField } from '@/registry/components/search-field/search-field'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { UnitDetailsDialog } from '~/components/domain/UnitDetailsDialog'
import { ago } from '~/components/domain/UnitTelematics'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { useEditSetting, useFleetLive, useUnitOptions, useUnits } from '~/lib/queries'
import { OWNERSHIP, region, titleCase, vinNote } from '~/lib/unitDisplay'
import { cn } from '~/lib/utils'

export const Route = createFileRoute('/units/')({ component: Units })

type Row = Unit & { live?: UnitLive; vinNote: string | null }
const EMPTY: Row[] = []

/** Trailer sections, as on the fleet's ACTIVE TRAILERS sheet. */
const TRAILER_GROUPS = ['Reefer', 'Dry van', 'Step deck', 'Chip', 'Other']
function trailerGroup(u: Unit): string {
  const t = (u.unitType ?? '').toLowerCase()
  const n = u.unitNumber.toUpperCase()
  if (t.includes('reefer') || /^R\d/.test(n)) return 'Reefer'
  if (t.includes('dry') || /^V\d/.test(n)) return 'Dry van'
  if (t.includes('deck') || n.startsWith('TSD')) return 'Step deck'
  if (t.includes('chip') || /^C[BV]\d/.test(n)) return 'Chip'
  return 'Other'
}

const dot = (tone: string) => <span className={cn('size-[7px] shrink-0 rounded-full', tone)} />
const muted = <span className="text-fg-3">—</span>

const unitCol: GridColumn<Row> = {
  id: 'unitNumber',
  header: 'Unit',
  width: 104,
  pinned: true,
  value: (u) => u.unitNumber,
  // The way into the unit page: a real link (click, middle-click for a new tab, or Enter on this cell).
  cell: (u) => (
    <Link
      to="/units/$unitId"
      params={{ unitId: u.id }}
      className={cn('font-semibold tracking-[.01em] whitespace-nowrap hover:text-accent hover:underline hover:underline-offset-3', u.status !== 'active' && 'text-fg-3 line-through')}
      onClick={(e) => e.stopPropagation()}
    >
      {u.unitNumber}
    </Link>
  ),
}
const plateCol: GridColumn<Row> = { id: 'plate', header: 'Plate', width: 100, value: (u) => u.plate, cell: (u) => <span className="tabular">{u.plate ?? muted}</span>, edit: { field: 'plate', kind: 'text' } }
const vinCol: GridColumn<Row> = {
  id: 'vin',
  header: 'VIN',
  width: 204,
  value: (u) => u.vin,
  cell: (u) =>
    !u.vin ? (
      muted
    ) : (
      <span className={cn('num text-[12.5px]', u.vinNote ? 'text-review' : 'text-fg-2')} title={u.vinNote ?? undefined}>
        {u.vin}
        {u.vinNote && <AlertTriangle className="ml-1 inline size-3 -translate-y-px" aria-label={u.vinNote} />}
      </span>
    ),
  edit: { field: 'vin', kind: 'text' },
}
const yearCol: GridColumn<Row> = { id: 'modelYear', header: 'Year', width: 70, align: 'right', value: (u) => u.modelYear, cell: (u) => <span className="tabular">{u.modelYear ?? muted}</span>, edit: { field: 'modelYear', kind: 'number' } }
const makeCol = (width: number): GridColumn<Row> => ({ id: 'make', header: 'Make', width, value: (u) => u.make, cell: (u) => <span className="truncate">{titleCase(u.make) ?? muted}</span>, edit: { field: 'make', kind: 'text' } })
const ownCol: GridColumn<Row> = {
  id: 'ownership',
  header: 'Ownership',
  width: 132,
  value: (u) => (u.ownership ? OWNERSHIP[u.ownership] : null),
  cell: (u) => <span className="truncate text-fg-2">{u.ownership ? OWNERSHIP[u.ownership] : muted}</span>,
  edit: { field: 'ownership', kind: 'select', options: ['owned', 'leased', 'owner_operator'], initial: (u) => u.ownership ?? '' },
}
const spendCol: GridColumn<Row> = { id: 'spend', header: 'Spend in range', width: 128, align: 'right', value: (u) => u.spendCadMinor, cell: (u) => (u.spendCadMinor ? <span className="tabular">{formatMinor(u.spendCadMinor)}</span> : muted), exportValue: (u) => u.spendCadMinor / 100 }
const flagsCol: GridColumn<Row> = {
  id: 'flags',
  header: 'Flags',
  width: 72,
  align: 'right',
  value: (u) => u.openFlags,
  cell: (u) => (u.openFlags ? <span className="inline-flex items-center gap-1 text-xs font-medium text-review"><AlertTriangle className="size-3" aria-hidden />{u.openFlags}</span> : null),
}
const statusCol: GridColumn<Row> = {
  id: 'status',
  header: 'Status',
  width: 150,
  value: (u) => u.status,
  cell: (u) => (
    <span className="inline-flex min-w-0 items-center gap-[7px] text-[13px] text-fg-2" title={u.retiredNote ?? undefined}>
      {dot(u.status === 'active' ? 'bg-approved' : 'bg-draft')}
      <span className="truncate">{u.status === 'active' ? 'Active' : `${u.status === 'sold' ? 'Sold' : 'Out of service'} · ${u.activeTo ?? ''}`}</span>
    </span>
  ),
  exportValue: (u) => (u.status === 'active' ? 'active' : `${u.status} ${u.activeTo ?? ''}`),
}

const truckColumns: GridColumn<Row>[] = [
  unitCol,
  plateCol,
  vinCol,
  yearCol,
  makeCol(180),
  ownCol,
  {
    id: 'samsara',
    header: 'Samsara',
    width: 160,
    value: (u) => u.live?.observedAt ?? null,
    cell: (u) =>
      !u.live ? (
        <span className="text-[12.5px] text-fg-3">Not linked</span>
      ) : u.live.offline ? (
        <span className="inline-flex min-w-0 items-center gap-[7px] text-[13px] text-error" title={`Last data ${u.live.observedAt}`}>{dot('bg-error')}<span className="truncate">Offline · {ago(u.live.observedAt)}</span></span>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-[7px] text-[13px] text-fg-2">
          {dot(u.live.speedKph ? 'bg-approved' : 'bg-draft')}
          <span className="truncate">{u.live.speedKph ? `${Math.round(u.live.speedKph)} km/h` : 'Parked'} · {ago(u.live.observedAt)}</span>
        </span>
      ),
  },
  { id: 'place', header: 'Where', width: 200, value: (u) => u.live?.place ?? null, cell: (u) => <span className="truncate text-fg-2" title={u.live?.place ?? undefined}>{u.live?.place ?? ''}</span> },
  {
    id: 'fuel',
    header: 'Fuel',
    width: 100,
    value: (u) => u.live?.fuelPercent ?? null,
    cell: (u) => {
      const p = u.live?.fuelPercent
      if (p == null) return null
      const low = p < 20
      return (
        <span className="inline-flex items-center gap-[7px]">
          <span className="h-[5px] w-[34px] overflow-hidden rounded-full bg-muted">
            <span className={cn('block h-full rounded-full', low ? 'bg-review' : 'bg-fg-3')} style={{ width: `${Math.max(0, Math.min(100, p))}%` }} />
          </span>
          <span className={cn('tabular text-[13px]', low ? 'text-review' : 'text-fg-2')}>{Math.round(p)}%</span>
        </span>
      )
    },
  },
  { id: 'odometer', header: 'Odometer', width: 116, align: 'right', value: (u) => u.live?.odometerKm ?? u.latestOdometerKm, cell: (u) => { const v = u.live?.odometerKm ?? u.latestOdometerKm; return v ? <span className="tabular">{formatInt(v)} km</span> : muted }, exportValue: (u) => u.live?.odometerKm ?? u.latestOdometerKm },
  {
    id: 'faults',
    header: 'Faults',
    width: 76,
    align: 'right',
    value: (u) => (u.live?.faultLamp === 'stop' ? 1000 : u.live?.faultLamp === 'warning' ? 500 : 0) + (u.live?.faultCodes.length ?? 0),
    cell: (u) =>
      !u.live?.faultCodes.length ? null : (
        <span
          className={cn('inline-flex items-center gap-1 text-xs font-medium', u.live.faultLamp === 'stop' ? 'text-error' : u.live.faultLamp === 'warning' ? 'text-review' : 'text-fg-3')}
          title={`${u.live.faultLamp === 'stop' ? 'Stop lamp on' : u.live.faultLamp === 'warning' ? 'Warning lamp on' : 'No dash lamp'} · ${u.live.faultCodes.join(', ')}`}
        >
          {u.live.faultLamp && <AlertTriangle className="size-3" aria-hidden />}
          {u.live.faultCodes.length}
        </span>
      ),
    exportValue: (u) => u.live?.faultCodes.join(' ') ?? '',
  },
  {
    id: 'tank',
    header: 'Tank',
    width: 104,
    align: 'right',
    value: (u) => u.tankLitres,
    cell: (u) =>
      u.tankLitres == null ? (
        muted
      ) : (
        <span className="inline-flex items-center gap-1.5" title={u.tankSource === 'estimated' ? 'Looked up for this model; calibrates from Petro-Pass fills vs Samsara later' : 'Measured'}>
          <span className="tabular">{formatInt(u.tankLitres)} L</span>
          {u.tankSource === 'estimated' && <span className="rounded border border-line px-1 text-[10.5px] text-fg-3">est.</span>}
        </span>
      ),
    edit: { field: 'tankLitres', kind: 'number' },
  },
  spendCol,
  flagsCol,
  statusCol,
]

const trailerColumns: GridColumn<Row>[] = [
  unitCol,
  { id: 'unitType', header: 'Type', width: 116, value: (u) => u.unitType, cell: (u) => <span className="truncate text-fg-2">{titleCase(u.unitType) ?? muted}</span>, edit: { field: 'unitType', kind: 'text' } },
  plateCol,
  { id: 'province', header: 'Prov.', width: 70, value: (u) => region(u.province), cell: (u) => <span className="text-fg-2" title={u.province ?? undefined}>{region(u.province) ?? muted}</span>, edit: { field: 'province', kind: 'text', initial: (u) => u.province ?? '' } },
  vinCol,
  yearCol,
  makeCol(150),
  ownCol,
  {
    id: 'safetyDue',
    header: 'Safety due',
    width: 170,
    value: (u) => u.safetyDue,
    cell: (u) => {
      if (!u.safetyDue) return muted
      const days = daysBetween(isoDate(new Date()), u.safetyDue)
      if (days < 0) return <span className="tabular text-[13px] font-medium text-error">{u.safetyDue} · overdue</span>
      if (days <= 30) return <span className="tabular text-[13px] font-medium text-review">{u.safetyDue} · {days} d</span>
      return <span className="tabular text-fg-2">{u.safetyDue}</span>
    },
  },
  spendCol,
  flagsCol,
  statusCol,
]

function Units() {
  const f = useGlobalFilters()
  const units = useUnits()
  const all = useUnitOptions()
  const edit = useEditSetting('units')
  const live = useFleetLive()
  const [q, setQ] = useState('')
  const [show, setShow] = useState<'active' | 'retired' | 'all'>('active')
  const [adding, setAdding] = useState(false)
  // The tabs and the top bar's truck/trailer toggle are the same setting; "all" shows trucks.
  const kind = f.kind === 'trailer' ? 'trailer' : 'truck'

  const allRows = useMemo<Row[]>(() => {
    if (!units.data) return EMPTY
    const byUnit = new Map((live.data ?? []).map((l) => [l.unitId, l]))
    return units.data
      .filter((u) => u.kind === kind)
      .map((u) => ({ ...u, live: byUnit.get(u.id), vinNote: vinNote(u) }))
  }, [units.data, live.data, kind])
  const rows = useMemo(() => (show === 'all' ? allRows : allRows.filter((u) => (show === 'active' ? u.status === 'active' : u.status !== 'active'))), [allRows, show])
  const retiredCount = allRows.filter((u) => u.status !== 'active').length
  // Counts from the whole fleet, not the filtered list, so a tab never reads "0 trucks".
  const counts = useMemo(() => {
    const active = (all.data ?? []).filter((u) => u.status === 'active')
    return { truck: active.filter((u) => u.kind === 'truck').length, trailer: active.filter((u) => u.kind === 'trailer').length }
  }, [all.data])

  return (
    <Page fill>
      <PageHeader
        title="Units"
        description={`${counts.truck} trucks · ${counts.trailer} trailers active. Same fields as ACTIVE TRUCKS / ACTIVE TRAILERS. Double-click a cell to change it; open a unit to change its number, retire or delete it.`}
        actions={
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add unit
          </Button>
        }
      />
      <div role="tablist" aria-label="Unit kind" className="flex gap-0.5 border-b border-line">
        {(['truck', 'trailer'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            className={cn('-mb-px border-b-2 px-3 py-[7px] text-[13.5px] font-medium', kind === k ? 'border-accent text-fg' : 'border-transparent text-fg-3 hover:text-fg')}
            onClick={() => f.set({ kind: k })}
          >
            {k === 'truck' ? 'Trucks' : 'Trailers'}
            <span className="ml-1 text-[11.5px] font-normal text-fg-3 tabular">{counts[k]}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72 [&_label]:sr-only">
          <SearchField label="Search units" placeholder="Unit, plate, VIN, make…" value={q} onValueChange={setQ} />
        </div>
        <SegmentedControl
          label="Show"
          value={show}
          onValueChange={(v) => setShow(v as typeof show)}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'retired', label: 'Retired', accessory: retiredCount ? <span className="ml-1 text-[11px] opacity-60 tabular">{retiredCount}</span> : undefined },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>
      {isFailed(units) ? (
        <LoadFailed query={units} what="units" className="rounded-panel border border-line bg-surface" />
      ) : (
        <DataGrid
          key={kind}
          ariaLabel={kind === 'truck' ? 'Trucks' : 'Trailers'}
          exportName={kind === 'truck' ? 'units_trucks' : 'units_trailers'}
          rows={rows}
          columns={kind === 'truck' ? truckColumns : trailerColumns}
          getRowId={(u) => u.id}
          search={q}
          loading={isWaiting(units)}
          groupBy={kind === 'trailer' ? trailerGroup : undefined}
          groupOrder={TRAILER_GROUPS}
          onEdit={(u, field, value) =>
            edit.mutate({ id: u.id, edit: { field, value } }, { onSuccess: () => toast.success(field === 'tankLitres' ? `Unit ${u.unitNumber}: tank size saved (estimated)` : `Unit ${u.unitNumber} saved`), onError: (e) => toast.error(e.message) })
          }
        />
      )}
      <UnitDetailsDialog open={adding} unit={null} onClose={() => setAdding(false)} />
    </Page>
  )
}
