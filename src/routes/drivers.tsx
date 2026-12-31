import { createFileRoute } from '@tanstack/react-router'
import { Eye, EyeOff, Trash2, UserPlus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { formatMinor } from '@shared/format'
import type { Driver } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { SearchField } from '@/registry/components/search-field/search-field'
import { NewDriverDialog } from '~/components/domain/NewDriverDialog'
import { RemoveDriverDialog } from '~/components/domain/RemoveDriverDialog'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useDrivers, useEditSetting } from '~/lib/queries'
import { cn } from '~/lib/utils'

const search = z.object({
  q: z.string().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/drivers')({ validateSearch: search, component: Drivers })

const EMPTY: Driver[] = []
const mask = (p: string | null) => (p ? p.replace(/\d(?=\d{2})/g, '•') : '')

/** Driver phone numbers are personal data: masked by default, revealed one row at a time, never exported unmasked. */
function Drivers() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const drivers = useDrivers()
  const q = s.q ?? ''
  const [revealed, setRevealed] = useState<Set<string>>(new Set())
  const editPay = useEditSetting('drivers')
  const [adding, setAdding] = useState<string | null>(null)
  const [removing, setRemoving] = useState<Driver | null>(null)
  // Active first, then by name; inactive drivers stay listed so their history is easy to find.
  const sorted = useMemo(() => [...(drivers.data ?? EMPTY)].sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'active' ? -1 : 1)), [drivers.data])

  const columns = useMemo<GridColumn<Driver>[]>(
    () => [
      { id: 'name', header: 'Name', width: 240, value: (d) => d.name, cell: (d) => <span className="font-medium">{d.name}</span>, pinned: true, edit: { field: 'name', kind: 'text' } },
      {
        id: 'phone',
        header: 'Phone',
        width: 190,
        sortable: false,
        value: () => null,
        exportValue: (d) => mask(d.phone),
        // Editing shows the number in the cell editor; it was typed by the office, so that is expected.
        edit: { field: 'phone', kind: 'text', initial: (d) => d.phone ?? '' },
        cell: (d) => (
          <span className="flex items-center gap-2">
            <span className="num text-[12.5px]">{revealed.has(d.id) ? d.phone : mask(d.phone)}</span>
            {d.phone && (
              <button
                type="button"
                className="rounded p-0.5 text-fg-3 hover:bg-muted hover:text-fg"
                aria-label={revealed.has(d.id) ? `Hide ${d.name}'s phone` : `Show ${d.name}'s phone`}
                onClick={(e) => {
                  e.stopPropagation()
                  setRevealed((s) => {
                    const n = new Set(s)
                    if (n.has(d.id)) n.delete(d.id)
                    else n.add(d.id)
                    return n
                  })
                }}
              >
                {revealed.has(d.id) ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            )}
          </span>
        ),
      },
      {
        id: 'pay',
        header: 'Pay $/mi (set by office)',
        width: 110,
        align: 'right',
        value: (d) => d.payPerMileMinor,
        cell: (d) => <span className="num text-[12.5px]">{d.payPerMileMinor == null ? <span className="text-fg-3">—</span> : formatMinor(d.payPerMileMinor)}</span>,
        exportValue: (d) => (d.payPerMileMinor == null ? null : d.payPerMileMinor / 100),
        edit: { field: 'payPerMileMinor', kind: 'money', initial: (d) => (d.payPerMileMinor == null ? '' : (d.payPerMileMinor / 100).toFixed(2)) },
      },
      {
        id: 'employment',
        header: 'Employee / owner-op',
        width: 150,
        value: (d) => d.employment ?? '',
        cell: (d) => <span className="text-[12.5px]">{d.employment === 'owner_operator' ? 'Owner-operator' : d.employment === 'employee' ? 'Employee' : <span className="text-fg-3">—</span>}</span>,
        exportValue: (d) => (d.employment === 'owner_operator' ? 'Owner-operator' : d.employment === 'employee' ? 'Employee' : null),
        edit: { field: 'employment', kind: 'select', options: ['employee', 'owner_operator'], initial: (d) => d.employment ?? '' },
      },
      {
        id: 'status',
        header: 'Status',
        width: 110,
        value: (d) => d.status,
        cell: (d) => <span className={cn('inline-flex items-center gap-1.5 text-xs capitalize', d.status === 'active' ? 'text-approved' : 'text-fg-3')}><span className={cn('size-1.5 rounded-full', d.status === 'active' ? 'bg-approved' : 'bg-draft')} />{d.status}</span>,
        edit: { field: 'status', kind: 'select', options: ['active', 'inactive'] },
      },
      {
        id: 'remove',
        header: '',
        width: 52,
        align: 'center',
        sortable: false,
        hideInExport: true,
        value: () => null,
        cell: (d) => (
          <button
            type="button"
            className="grid size-7 place-items-center rounded-md text-fg-3 hover:bg-error-bg hover:text-error"
            aria-label={`Remove ${d.name}`}
            title={`Remove ${d.name}`}
            onClick={(e) => {
              e.stopPropagation()
              setRemoving(d)
            }}
          >
            <Trash2 className="size-3.5" />
          </button>
        ),
      },
    ],
    [revealed],
  )

  return (
    <Page fill>
      <PageHeader
        title="Drivers"
        description="Double-click a name, phone, pay or status to change it. Pay $/mi is each driver's default for trip pay (a trip can override it at review). Inactive drivers keep their history but can't be picked on new trips or dispatches. The bin removes a driver added by mistake."
        actions={
          <Button size="sm" onClick={() => setAdding('')}>
            <UserPlus className="size-4" /> Add driver
          </Button>
        }
      />
      <div className="w-full sm:w-72 [&_label]:sr-only">
        <SearchField label="Search drivers" placeholder="Search by name…" value={q} onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, q: v || undefined }), replace: true })} />
      </div>
      {isFailed(drivers) ? (
        <LoadFailed query={drivers} what="drivers" className="rounded-panel border border-line bg-surface" />
      ) : (
        <div className="flex min-h-0 max-w-3xl flex-1 flex-col">
          <DataGrid
            ariaLabel="Drivers"
            exportName="drivers"
            rows={sorted}
            columns={columns}
            getRowId={(d) => d.id}
            search={q}
            focusRowId={s.focus}
            loading={isWaiting(drivers)}
            onEdit={(d, field, value) =>
              editPay.mutate(
                { id: d.id, edit: { field, value } },
                {
                  onSuccess: () => toast.success(field === 'status' ? `${d.name} is now ${value}` : field === 'payPerMileMinor' ? `${d.name}: pay updated` : `${d.name}: ${field} updated`),
                  onError: (e) => toast.error(e.message),
                },
              )
            }
          />
        </div>
      )}
      <NewDriverDialog initialName={adding} onClose={() => setAdding(null)} />
      <RemoveDriverDialog driver={removing} onClose={() => setRemoving(null)} />
    </Page>
  )
}
