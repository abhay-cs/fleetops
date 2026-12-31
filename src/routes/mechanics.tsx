import { createFileRoute } from '@tanstack/react-router'
import { Wrench } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import type { Mechanic } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { SearchField } from '@/registry/components/search-field/search-field'
import { NewMechanicDialog } from '~/components/domain/NewMechanicDialog'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useEditMechanic, useMechanics } from '~/lib/queries'
import { cn } from '~/lib/utils'

const search = z.object({
  q: z.string().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/mechanics')({ validateSearch: search, component: Mechanics })

const EMPTY: Mechanic[] = []

const columns: GridColumn<Mechanic>[] = [
  { id: 'name', header: 'Name', width: 260, value: (m) => m.name, cell: (m) => <span className="font-medium">{m.name}</span>, pinned: true, edit: { field: 'name', kind: 'text' } },
  {
    id: 'status',
    header: 'Status',
    width: 110,
    value: (m) => m.status,
    cell: (m) => <span className={cn('inline-flex items-center gap-1.5 text-xs capitalize', m.status === 'active' ? 'text-approved' : 'text-fg-3')}><span className={cn('size-1.5 rounded-full', m.status === 'active' ? 'bg-approved' : 'bg-draft')} />{m.status}</span>,
    edit: { field: 'status', kind: 'select', options: ['active', 'inactive'] },
  },
]

function Mechanics() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const mechanics = useMechanics()
  const edit = useEditMechanic()
  const q = s.q ?? ''
  const [adding, setAdding] = useState<string | null>(null)
  const sorted = useMemo(() => [...(mechanics.data ?? EMPTY)].sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'active' ? -1 : 1)), [mechanics.data])

  return (
    <Page fill>
      <PageHeader
        title="Mechanics"
        description="The people who do repairs in-house. A work order's “By” that matches a name here (or an outside shop on the Vendors page) isn't flagged. Double-click a name or status to change it."
        actions={
          <Button size="sm" onClick={() => setAdding('')}>
            <Wrench className="size-4" /> Add mechanic
          </Button>
        }
      />
      <div className="w-full sm:w-72 [&_label]:sr-only">
        <SearchField label="Search mechanics" placeholder="Search by name…" value={q} onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, q: v || undefined }), replace: true })} />
      </div>
      {isFailed(mechanics) ? (
        <LoadFailed query={mechanics} what="mechanics" className="rounded-panel border border-line bg-surface" />
      ) : (
        <div className="flex min-h-0 max-w-xl flex-1 flex-col">
          <DataGrid
            ariaLabel="Mechanics"
            exportName="mechanics"
            rows={sorted}
            columns={columns}
            getRowId={(m) => m.id}
            search={q}
            focusRowId={s.focus}
            loading={isWaiting(mechanics)}
            onEdit={(m, field, value) =>
              edit.mutate(
                { id: m.id, edit: { field, value } },
                { onSuccess: () => toast.success(field === 'status' ? `${m.name} is now ${value}` : `${m.name}: name updated`), onError: (e) => toast.error(e.message) },
              )
            }
          />
        </div>
      )}
      <NewMechanicDialog initialName={adding} onClose={() => setAdding(null)} />
    </Page>
  )
}
