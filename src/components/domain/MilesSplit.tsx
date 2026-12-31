// Loaded vs dead miles: one bar and its key for a truck's month (the monthly report), and the per-truck table for the fleet
// (Analytics). The split is worked out in shared/tripModel.ts (milesSplit) from approved trip sheets only.
import { useNavigate } from '@tanstack/react-router'
import { formatInt } from '@shared/format'
import { emptyShare } from '@shared/tripModel'
import type { MilesSplit, UnitMilesSplit } from '@shared/types'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Panel } from '~/components/ops/Page'
import { UnitChip } from '~/components/ops/UnitChip'
import { useGlobalFilters } from '~/lib/filters'
import { useMilesSplit } from '~/lib/queries'
import { cn } from '~/lib/utils'

type PartKey = 'loaded' | 'dead' | 'otherEmpty' | 'notLinked'
/** Always in this order and colour. Not-linked miles are hatched: nobody knows yet whether they were loaded. */
const PARTS: { key: PartKey; label: string; fill: string }[] = [
  { key: 'loaded', label: 'Loaded', fill: 'bg-series-1' },
  { key: 'dead', label: 'Dead miles between loads', fill: 'bg-series-3' },
  { key: 'otherEmpty', label: 'Other empty miles', fill: 'bg-line-strong' },
  { key: 'notLinked', label: 'Not linked to a load', fill: 'border border-line-strong bg-[repeating-linear-gradient(135deg,var(--color-line-strong)_0_1px,transparent_1px_4px)]' },
]

/** Share of the miles whose loads are known, so an unlinked sheet doesn't make a truck look better or worse. */
const shareOf = (s: MilesSplit, miles: number) => (s.miles - s.notLinked > 0 ? miles / (s.miles - s.notLinked) : null)
const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`)
const partText = (s: MilesSplit, p: (typeof PARTS)[number]) => `${p.label} ${formatInt(s[p.key])} mi${p.key === 'notLinked' ? '' : ` (${pct(shareOf(s, s[p.key]))})`}`

function SplitBar({ split: s, className }: { split: MilesSplit; className?: string }) {
  const parts = PARTS.filter((p) => s[p.key] > 0)
  return (
    <div className={cn('flex gap-0.5 overflow-hidden rounded-full', className)} role="img" aria-label={parts.map((p) => partText(s, p)).join(', ') || 'No miles'}>
      {parts.map((p) => (
        <span key={p.key} title={partText(s, p)} className={cn('h-full min-w-0.5', p.fill)} style={{ flex: `${s[p.key]} 0 0` }} />
      ))}
    </div>
  )
}

/** Sheets without an odometer, and miles with no load linked: what the split leaves out, and why. */
function SplitNote({ split: s }: { split: MilesSplit }) {
  const notes = [
    s.notLinked > 0 && 'Some trip sheets have a load that isn’t linked. Percentages leave those miles out until it is.',
    s.noOdometer > 0 && `${s.noOdometer} approved trip ${s.noOdometer === 1 ? 'sheet has' : 'sheets have'} no odometer and can’t be counted.`,
  ].filter(Boolean)
  return notes.length ? <p className="text-[12px] text-fg-3">{notes.join(' ')}</p> : null
}

/** One truck's month. */
export function MilesSplitPanel({ split: s }: { split: MilesSplit }) {
  return (
    <Panel title="Loaded and dead miles" description={`${formatInt(s.miles)} mi driven, from the odometer on approved trip sheets`} bodyClassName="grid gap-3">
      {s.miles > 0 ? (
        <>
          <SplitBar split={s} className="h-3" />
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {PARTS.filter((p) => p.key !== 'notLinked' || s.notLinked > 0).map((p) => (
              <div key={p.key} className="min-w-0">
                <dt className="flex items-center gap-1.5 text-[12px] text-fg-2">
                  <span className={cn('size-2 shrink-0 rounded-[2px]', p.fill)} aria-hidden />
                  {p.label}
                </dt>
                <dd className="num mt-0.5 text-lg font-semibold">
                  {formatInt(s[p.key])} mi {p.key !== 'notLinked' && <span className="text-[12px] font-normal text-fg-3">{pct(shareOf(s, s[p.key]))}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="text-[13px] text-fg-3">No approved trip sheets with an odometer this month.</p>
      )}
      <SplitNote split={s} />
    </Panel>
  )
}

const sumOf = (rows: readonly UnitMilesSplit[], k: keyof MilesSplit) => rows.reduce((a, r) => a + r[k], 0)
const milesCol = (id: keyof MilesSplit, header: string, width: number): GridColumn<UnitMilesSplit> => ({
  id,
  header,
  width,
  align: 'right',
  value: (r) => r[id],
  cell: (r) => <span className="num">{formatInt(r[id])}</span>,
  exportFormat: '#,##0',
  total: (rows) => ({ display: formatInt(sumOf(rows, id)), value: sumOf(rows, id) }),
})

const columns = (withUnlinked: boolean): GridColumn<UnitMilesSplit>[] => [
  { id: 'unit', header: 'Truck', width: 96, value: (r) => r.unit.unitNumber, cell: (r) => <UnitChip unit={r.unit} />, pinned: true },
  milesCol('miles', 'Miles driven', 112),
  milesCol('loaded', 'Loaded', 96),
  milesCol('dead', 'Dead between loads', 150),
  milesCol('otherEmpty', 'Other empty', 112),
  ...(withUnlinked ? [milesCol('notLinked', 'Not linked', 100)] : []),
  {
    id: 'share',
    header: 'Empty share',
    width: 108,
    align: 'right',
    value: emptyShare,
    cell: (r) => <span className="num font-medium">{pct(emptyShare(r))}</span>,
    exportFormat: '0%',
    total: (rows) => {
      const known = sumOf(rows, 'miles') - sumOf(rows, 'notLinked')
      const v = known > 0 ? (sumOf(rows, 'dead') + sumOf(rows, 'otherEmpty')) / known : null
      return { display: pct(v), value: v }
    },
  },
  { id: 'split', header: 'Split', width: 220, sortable: false, hideInExport: true, value: () => null, cell: (r) => <SplitBar split={r} className="h-2 w-full" /> },
]

/** Every truck for the page's date range, emptiest first. */
export function FleetMilesSplitPanel() {
  const f = useGlobalFilters()
  const q = useMilesSplit()
  const navigate = useNavigate()
  const d = q.data
  return (
    <Panel title="Loaded and dead miles" description="From approved trip sheets that ended in the date range. Emptiest trucks first." bodyClassName="flex h-[26rem] flex-col gap-2 p-3">
      {isFailed(q) ? (
        <LoadFailed query={q} what="loaded and dead miles" />
      ) : (
        <>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-fg-2" aria-label="Key">
            {PARTS.filter((p) => p.key !== 'notLinked' || (d?.total.notLinked ?? 0) > 0).map((p) => (
              <li key={p.key} className="flex items-center gap-1.5">
                <span className={cn('size-2 rounded-[2px]', p.fill)} aria-hidden />
                {p.label}
              </li>
            ))}
          </ul>
          <DataGrid
            ariaLabel="Loaded and dead miles by truck"
            exportName={`loaded-dead-miles_${f.from}_${f.to}`}
            rows={d?.rows ?? []}
            columns={columns((d?.total.notLinked ?? 0) > 0)}
            getRowId={(r) => r.unit.id}
            loading={isWaiting(q)}
            totalsLabel="Fleet"
            empty={<p className="text-sm text-fg-3">No approved trip sheets in this date range.</p>}
            onOpen={(r) => void navigate({ to: '/units/$unitId', params: { unitId: r.unit.id }, search: { tab: 'monthly' } })}
          />
          {d && <SplitNote split={d.total} />}
        </>
      )}
    </Panel>
  )
}
