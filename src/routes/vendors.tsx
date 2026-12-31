import { createFileRoute } from '@tanstack/react-router'
import { Check, GitMerge, Split } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { formatMinor } from '@shared/format'
import type { Vendor, VendorCluster } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/components/tabs/tabs'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { ComingSoon } from '~/components/ops/ComingSoon'
import { CardsSkeleton, isFailed, isWaiting, LoadFailed, Loading } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { isComingSoon } from '~/lib/comingSoon'
import { useResolveCluster, useVendorClusters, useVendors } from '~/lib/queries'
import { cn } from '~/lib/utils'

export const Route = createFileRoute('/vendors')({ component: Vendors })

const EMPTY: Vendor[] = []

const columns: GridColumn<Vendor>[] = [
  { id: 'name', header: 'Vendor', width: 230, value: (v) => v.canonicalName, cell: (v) => <span className="font-medium">{v.canonicalName}</span>, pinned: true },
  { id: 'category', header: 'Category', width: 130, value: (v) => v.category, cell: (v) => <span className="capitalize">{v.category}</span> },
  { id: 'aliases', header: 'Spellings seen', width: 380, value: (v) => v.aliases.join(', '), cell: (v) => <span className="truncate text-fg-2">{v.aliases.join(' · ')}</span> },
  { id: 'poCount', header: 'Approved POs', width: 120, align: 'right', value: (v) => v.poCount, cell: (v) => <span className="num">{v.poCount}</span> },
  { id: 'spend', header: 'Spend (CAD)', width: 130, align: 'right', value: (v) => v.spendCadMinor, cell: (v) => <span className="num">{formatMinor(v.spendCadMinor)}</span>, exportValue: (v) => v.spendCadMinor / 100 },
]

function Vendors() {
  const vendors = useVendors()
  const clusters = useVendorClusters()
  const soon = isComingSoon('vendorMerge')
  const pending = clusters.data?.filter((c) => c.status === 'pending') ?? []
  const done = clusters.data?.filter((c) => c.status !== 'pending') ?? []

  return (
    <Page>
      <PageHeader title="Vendors" description="Different spellings of the same supplier are kept under one vendor. Merges are never applied without a human check." />
      <Tabs defaultValue={pending.length && !soon ? 'merge' : 'list'}>
        <TabsList>
          <TabsTrigger value="merge">Merge review {pending.length > 0 && <span className="ml-1 rounded-full bg-review-bg px-1.5 text-[11px] text-review">{pending.length}</span>}</TabsTrigger>
          <TabsTrigger value="list">All vendors</TabsTrigger>
        </TabsList>
        <TabsContent value="merge" className="mt-4 space-y-3">
          {soon && (
            <ComingSoon className="rounded-panel border border-line bg-surface">
              Suggested vendor merges are not ready yet. The vendors you have are listed under All vendors.
            </ComingSoon>
          )}
          {!soon && isFailed(clusters) && <LoadFailed query={clusters} what="merge suggestions" className="rounded-panel border border-line bg-surface" />}
          {!soon && isWaiting(clusters) && <Loading label="Loading merge suggestions"><CardsSkeleton /></Loading>}
          {!soon && pending.length === 0 && clusters.data && <p className="rounded-panel border border-line bg-surface p-6 text-center text-sm text-fg-3">No merges waiting.</p>}
          <div className="grid gap-3 lg:grid-cols-2">
            {pending.map((c) => (
              <ClusterCard key={c.id} c={c} />
            ))}
          </div>
          {done.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-fg-2">{done.length} already decided</summary>
              <ul className="mt-2 space-y-1 text-xs text-fg-2">
                {done.map((c) => (
                  <li key={c.id}>
                    {c.status === 'accepted' ? '✓ Merged into' : '✂ Kept separate:'} <b>{c.suggestedName}</b> ({c.members.filter((m) => m.include).map((m) => m.raw).join(', ')})
                  </li>
                ))}
              </ul>
            </details>
          )}
        </TabsContent>
        <TabsContent value="list" className="mt-4 h-[36rem]">
          {isFailed(vendors) ? <LoadFailed query={vendors} what="vendors" className="rounded-panel border border-line bg-surface" /> : <DataGrid ariaLabel="Vendors" exportName="vendors" rows={vendors.data ?? EMPTY} columns={columns} getRowId={(v) => v.id} loading={isWaiting(vendors)} />}
        </TabsContent>
      </Tabs>
    </Page>
  )
}

function ClusterCard({ c }: { c: VendorCluster }) {
  const resolve = useResolveCluster()
  const [name, setName] = useState(c.suggestedName)
  const [include, setInclude] = useState(() => new Set(c.members.filter((m) => m.include).map((m) => m.raw)))
  const total = useMemo(() => c.members.filter((m) => include.has(m.raw)).reduce((s, m) => s + m.count, 0), [c.members, include])
  const low = c.confidence < 0.7

  return (
    <section className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4">
      <header className="flex items-center gap-2">
        <GitMerge className="size-4 text-fg-3" />
        <input
          aria-label="Canonical vendor name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-[14px] font-semibold hover:border-line focus:border-accent focus:outline-none"
        />
        <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-medium', low ? 'bg-review-bg text-review' : 'bg-muted text-fg-2')} title="Similarity of the spellings">
          {Math.round(c.confidence * 100)}% similar
        </span>
      </header>
      <ul className="space-y-1">
        {c.members.map((m) => (
          <li key={m.raw}>
            <label className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-[13px] hover:bg-muted">
              <input
                type="checkbox"
                className="size-3.5 accent-(--accent)"
                checked={include.has(m.raw)}
                onChange={(e) =>
                  setInclude((s) => {
                    const n = new Set(s)
                    if (e.target.checked) n.add(m.raw)
                    else n.delete(m.raw)
                    return n
                  })
                }
              />
              <span className="num flex-1">“{m.raw}”</span>
              <span className="text-xs text-fg-3 tabular">{m.count} rows</span>
            </label>
          </li>
        ))}
      </ul>
      <footer className="flex items-center gap-2 border-t border-line-subtle pt-3">
        <span className="mr-auto text-xs text-fg-3">{total} rows would point to “{name}”</span>
        <Button size="sm" variant="ghost" onClick={() => resolve.mutate({ id: c.id, action: 'split' }, { onSuccess: () => toast('Kept separate') })}>
          <Split className="size-4" /> Not the same
        </Button>
        <Button
          size="sm"
          disabled={include.size < 1 || !name.trim()}
          loading={resolve.isPending}
          onClick={() =>
            resolve.mutate(
              { id: c.id, action: 'accept', name: name.trim(), members: [...include] },
              { onSuccess: () => toast.success(`Merged into ${name.trim()}`, { description: `${include.size} spellings are now aliases.` }), onError: (e) => toast.error(e.message) },
            )
          }
        >
          <Check className="size-4" /> Merge
        </Button>
      </footer>
    </section>
  )
}
