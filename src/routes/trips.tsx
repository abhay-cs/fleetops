import { createFileRoute } from '@tanstack/react-router'
import { CheckCircle2, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import type { Trip } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { countByStatus, GridToolbar, type StatusFilter } from '~/components/domain/GridToolbar'
import { TripDetailCard } from '~/components/domain/TripDetailCard'
import { TripPanel } from '~/components/domain/TripPanel'
import { DataGrid } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { useSetReviewStatus, useTrips } from '~/lib/queries'
import { tripColumns } from '~/modules/trips/columns'

const search = z.object({
  status: z.enum(['all', 'needs_review', 'draft', 'approved']).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
  open: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/trips')({ validateSearch: search, component: Trips })

const EMPTY: Trip[] = []

function Trips() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const f = useGlobalFilters()
  const trips = useTrips()
  const approve = useSetReviewStatus('trips')
  const [selection, setSelection] = useState<Record<string, boolean>>({})
  // Per-trip detail cards under each envelope row (open with ▸, or → on the first column).
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const status: StatusFilter = s.status ?? 'all'
  const setSearch = (patch: Partial<z.infer<typeof search>>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })

  const all = trips.data ?? EMPTY
  const rows = useMemo(() => (status === 'all' ? all : all.filter((t) => t.reviewStatus === status)), [all, status])
  const columns = useMemo(() => tripColumns(), [])
  const openRow = all.find((t) => t.id === s.open) ?? null
  const selectedIds = Object.keys(selection).filter((k) => selection[k])
  const anyOpen = rows.some((t) => expanded[t.id])

  const bulkApprove = () =>
    approve.mutate(
      { ids: selectedIds, status: 'approved' },
      {
        onSuccess: (r) => {
          toast.success(`${r.changed} trips approved`)
          setSelection({})
        },
        onError: (e) => toast.error('Some trips could not be approved', { description: e.message }),
      },
    )

  return (
    <Page fill>
      <PageHeader
        title="Trip sheets"
        description="One row per trip envelope, in the monthly report's columns. Totals are calculated, never typed; ✓ means the km match Samsara."
        actions={
          <>
            {rows.length > 0 && (
              <Button size="sm" variant="secondary" onClick={() => setExpanded(anyOpen ? {} : Object.fromEntries(rows.map((t) => [t.id, true])))}>
                {anyOpen ? <ChevronsDownUp className="size-4" /> : <ChevronsUpDown className="size-4" />} {anyOpen ? 'Collapse all' : 'Expand all'}
              </Button>
            )}
            {selectedIds.length > 0 && (
              <Button size="sm" onClick={bulkApprove} loading={approve.isPending}>
                <CheckCircle2 className="size-4" /> Approve {selectedIds.length}
              </Button>
            )}
          </>
        }
      />
      <GridToolbar q={s.q ?? ''} onQ={(q) => setSearch({ q: q || undefined })} status={status} onStatus={(v) => setSearch({ status: v === 'all' ? undefined : v })} counts={countByStatus(all)} />
      {isFailed(trips) ? (
        <LoadFailed query={trips} what="trip sheets" className="rounded-panel border border-line bg-surface" />
      ) : (
        <DataGrid
          ariaLabel="Trip sheets"
          exportName={`trip-sheets_${f.from}_${f.to}`}
          rows={rows}
          columns={columns}
          getRowId={(t) => t.id}
          search={s.q}
          loading={isWaiting(trips)}
          selectable
          selection={selection}
          onSelectionChange={setSelection}
          focusRowId={s.focus}
          onOpen={(row) => setSearch({ open: row.id })}
          renderDetail={(t) => <TripDetailCard trip={t} onOpen={() => setSearch({ open: t.id })} />}
          expanded={expanded}
          onExpandedChange={setExpanded}
          totalsLabel="Total"
          empty={<EmptyState title="No trip sheets" description="Nothing matches the date range, unit and status filters. Widen the range or clear the search." />}
        />
      )}
      <TripPanel trip={openRow} cur={f.cur} onClose={() => setSearch({ open: undefined })} />
    </Page>
  )
}
