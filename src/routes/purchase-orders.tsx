import { createFileRoute } from '@tanstack/react-router'
import { CheckCircle2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import type { PurchaseOrder } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Switch } from '@/registry/components/switch/switch'
import { Tabs, TabsList, TabsTrigger } from '@/registry/components/tabs/tabs'
import { countByStatus, GridToolbar, type StatusFilter } from '~/components/domain/GridToolbar'
import { PurchaseOrderPanel } from '~/components/domain/RecordPanel'
import { useRecordEditor } from '~/components/domain/useRecordEditor'
import { DataGrid } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { usePurchaseOrders, useSetReviewStatus } from '~/lib/queries'
import { purchaseOrderColumns } from '~/modules/purchase-orders/columns'

const search = z.object({
  ledger: z.enum(['main', 'extras']).optional().catch(undefined),
  status: z.enum(['all', 'needs_review', 'draft', 'approved']).optional().catch(undefined),
  payment: z.enum(['all', 'due', 'paid', 'unknown']).optional().catch(undefined),
  blanks: z.boolean().optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
  open: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/purchase-orders')({ validateSearch: search, component: PurchaseOrders })

const EMPTY: PurchaseOrder[] = []

function PurchaseOrders() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const f = useGlobalFilters()
  const ledger = s.ledger ?? 'main'
  const pos = usePurchaseOrders(ledger)
  const editor = useRecordEditor('purchase-orders')
  const approve = useSetReviewStatus('purchase-orders')
  const [selection, setSelection] = useState<Record<string, boolean>>({})
  const setSearch = (patch: Partial<z.infer<typeof search>>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })

  const status: StatusFilter = s.status ?? 'all'
  const payment = s.payment ?? 'all'
  const showBlanks = s.blanks ?? false
  const all = pos.data ?? EMPTY
  const filled = useMemo(() => all.filter((p) => p.poStatus !== 'issued'), [all])
  const blanks = all.length - filled.length
  const rows = useMemo(
    () =>
      (showBlanks ? all : filled)
        .filter((p) => status === 'all' || (p.poStatus !== 'issued' && p.reviewStatus === status))
        .filter((p) => payment === 'all' || p.paymentStatus === payment),
    [all, filled, showBlanks, status, payment],
  )
  const columns = useMemo(() => purchaseOrderColumns(f.cur, ledger), [f.cur, ledger])
  const selectedIds = Object.keys(selection).filter((k) => selection[k])
  const openRow = all.find((p) => p.id === s.open) ?? null

  return (
    <Page fill>
      <PageHeader
        title="Purchase orders"
        description="Same columns as PO_Record. The Extras ledger is the running shop-supplies sheet."
        actions={
          selectedIds.length > 0 && (
            <Button
              size="sm"
              loading={approve.isPending}
              onClick={() =>
                approve.mutate(
                  { ids: selectedIds, status: 'approved' },
                  { onSuccess: (r) => { toast.success(`${r.changed} POs approved`); setSelection({}) }, onError: (e) => toast.error('Some rows could not be approved', { description: e.message }) },
                )
              }
            >
              <CheckCircle2 className="size-4" /> Approve {selectedIds.length}
            </Button>
          )
        }
      />
      <Tabs value={ledger} onValueChange={(v) => { setSelection({}); setSearch({ ledger: v === 'main' ? undefined : (v as 'extras') }) }}>
        <TabsList>
          <TabsTrigger value="main">Main ledger</TabsTrigger>
          <TabsTrigger value="extras">Extras</TabsTrigger>
        </TabsList>
      </Tabs>
      <GridToolbar q={s.q ?? ''} onQ={(q) => setSearch({ q: q || undefined })} status={status} onStatus={(v) => setSearch({ status: v === 'all' ? undefined : v })} counts={countByStatus(filled)}>
        <SegmentedControl
          label="Payment status"
          value={payment}
          onValueChange={(v) => setSearch({ payment: v === 'all' ? undefined : (v as 'due') })}
          options={[
            { value: 'all', label: 'Any payment' },
            { value: 'due', label: 'Due' },
            { value: 'paid', label: 'Paid' },
            { value: 'unknown', label: 'Unknown' },
          ]}
        />
        {ledger === 'main' && blanks > 0 && (
          <Switch label={`Show ${blanks.toLocaleString()} pre-issued blank numbers`} checked={showBlanks} onCheckedChange={(c) => setSearch({ blanks: c || undefined })} />
        )}
      </GridToolbar>
      {isFailed(pos) ? (
        <LoadFailed query={pos} what="purchase orders" className="rounded-panel border border-line bg-surface" />
      ) : (
        <DataGrid
          ariaLabel={ledger === 'main' ? 'Purchase orders' : 'Extras ledger'}
          exportName={`po-record_${ledger}_${f.from}_${f.to}`}
          rows={rows}
          columns={columns}
          getRowId={(p) => p.id}
          search={s.q}
          loading={isWaiting(pos)}
          selectable
          selection={selection}
          onSelectionChange={setSelection}
          focusRowId={s.focus}
          rowClassName={(p) => (p.poStatus === 'issued' ? 'text-fg-3 [&_*]:text-fg-3' : undefined)}
          onEdit={(row, field, value, prev) => void editor.save(row.id, field, value, prev).catch(() => undefined)}
          onOpen={(row) => setSearch({ open: row.id })}
          empty={<EmptyState title="No purchase orders" description="Nothing matches the filters. Widen the date range, or clear the payment and status filters." />}
        />
      )}
      <PurchaseOrderPanel po={openRow} cur={f.cur} onClose={() => setSearch({ open: undefined })} />
    </Page>
  )
}
