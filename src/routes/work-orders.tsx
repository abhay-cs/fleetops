import { createFileRoute } from '@tanstack/react-router'
import { CheckCircle2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import type { WorkOrder } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { countByStatus, GridToolbar, type StatusFilter } from '~/components/domain/GridToolbar'
import { WorkOrderPanel } from '~/components/domain/RecordPanel'
import { useRecordEditor } from '~/components/domain/useRecordEditor'
import { DataGrid } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { useSetReviewStatus, useWorkOrders } from '~/lib/queries'
import { workOrderColumns } from '~/modules/work-orders/columns'

const search = z.object({
  status: z.enum(['all', 'needs_review', 'draft', 'approved']).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
  open: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/work-orders')({ validateSearch: search, component: WorkOrders })

const EMPTY: WorkOrder[] = []

function WorkOrders() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const f = useGlobalFilters()
  const wos = useWorkOrders()
  const editor = useRecordEditor('work-orders')
  const approve = useSetReviewStatus('work-orders')
  const [selection, setSelection] = useState<Record<string, boolean>>({})

  const status: StatusFilter = s.status ?? 'all'
  const setSearch = (patch: Partial<z.infer<typeof search>>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })

  const all = wos.data ?? EMPTY
  const rows = useMemo(() => (status === 'all' ? all : all.filter((w) => w.reviewStatus === status)), [all, status])
  const columns = useMemo(() => workOrderColumns(), [])
  const openRow = all.find((w) => w.id === s.open) ?? null
  const selectedIds = Object.keys(selection).filter((k) => selection[k])

  const bulkApprove = () =>
    approve.mutate(
      { ids: selectedIds, status: 'approved' },
      {
        onSuccess: (r) => {
          toast.success(`${r.changed} work orders approved`)
          setSelection({})
        },
        onError: (e) => toast.error('Some rows could not be approved', { description: e.message }),
      },
    )

  return (
    <Page fill>
      <PageHeader
        title="Work orders"
        description="Same columns as the Trucks sheet. Double-click or press Enter to edit a cell; every change is logged."
        actions={
          selectedIds.length > 0 && (
            <Button size="sm" onClick={bulkApprove} loading={approve.isPending}>
              <CheckCircle2 className="size-4" /> Approve {selectedIds.length}
            </Button>
          )
        }
      />
      <GridToolbar q={s.q ?? ''} onQ={(q) => setSearch({ q: q || undefined })} status={status} onStatus={(v) => setSearch({ status: v === 'all' ? undefined : v })} counts={countByStatus(all)} />
      {isFailed(wos) ? (
        <LoadFailed query={wos} what="work orders" className="rounded-panel border border-line bg-surface" />
      ) : (
        <DataGrid
          ariaLabel="Work orders"
          exportName={`work-orders_${f.from}_${f.to}`}
          rows={rows}
          columns={columns}
          getRowId={(w) => w.id}
          search={s.q}
          loading={isWaiting(wos)}
          selectable
          selection={selection}
          onSelectionChange={setSelection}
          focusRowId={s.focus}
          onEdit={(row, field, value, prev) => void editor.save(row.id, field, value, prev).catch(() => undefined)}
          onOpen={(row) => setSearch({ open: row.id })}
          empty={<EmptyState title="No work orders" description="Nothing matches the date range, unit and status filters. Widen the range or clear the search." />}
        />
      )}
      <WorkOrderPanel wo={openRow} onClose={() => setSearch({ open: undefined })} />
    </Page>
  )
}
