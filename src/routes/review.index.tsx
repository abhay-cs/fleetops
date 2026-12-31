import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Camera, Globe, Keyboard, Send } from 'lucide-react'
import { z } from 'zod'
import type { DocumentSummary } from '@shared/types'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { Tabs, TabsList, TabsTrigger } from '@/registry/components/tabs/tabs'
import { isFailed, isWaiting, LoadFailed, Loading, TableSkeleton } from '~/components/ops/Loading'
import { Kbd, Page, PageHeader } from '~/components/ops/Page'
import { StatusPill } from '~/components/ops/StatusPill'
import { useDocuments } from '~/lib/queries'
import { cn } from '~/lib/utils'

const search = z.object({ view: z.enum(['queue', 'approved', 'rejected', 'all']).optional().catch(undefined) })

export const Route = createFileRoute('/review/')({ validateSearch: search, component: ReviewQueue })

const CHANNEL = { telegram: { icon: Send, label: 'Telegram' }, web: { icon: Globe, label: 'Web upload' }, manual: { icon: Keyboard, label: 'Manual' }, excel_import: { icon: Camera, label: 'Excel import' } }
const TYPE = { work_order: 'Work order', purchase_order: 'PO / receipt', trip_sheet: 'Trip sheet', fuel_receipt: 'Fuel receipt' }

function age(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.round(mins / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

function ReviewQueue() {
  const s = Route.useSearch()
  const navigate = useNavigate()
  const view = s.view ?? 'queue'
  const docs = useDocuments(view)
  const first = docs.data?.find((d) => d.status === 'needs_review')

  return (
    <Page>
      <PageHeader
        title="Review queue"
        description="Oldest first. Check each photo against the extracted fields, fix what's wrong, approve."
        actions={
          first && (
            <Link to="/review/$documentId" params={{ documentId: first.id }} className="inline-flex h-(--control-height-sm) items-center gap-1.5 rounded-control bg-fg px-3 text-sm font-medium text-bg hover:opacity-90">
              Start reviewing <ArrowRight className="size-4" />
            </Link>
          )
        }
        meta={
          <span className="text-xs text-fg-3">
            In the review screen: <Kbd>⌘</Kbd>+<Kbd>Enter</Kbd> approve and next · <Kbd>Tab</Kbd> next field
          </span>
        }
      />
      <Tabs value={view} onValueChange={(v) => void navigate({ to: '/review', search: (prev) => ({ ...prev, view: v === 'queue' ? undefined : (v as 'all') }) })}>
        <TabsList>
          <TabsTrigger value="queue">To review</TabsTrigger>
          <TabsTrigger value="approved">Approved</TabsTrigger>
          <TabsTrigger value="rejected">Rejected</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {isFailed(docs) ? (
        <LoadFailed query={docs} what="review queue" className="rounded-panel border border-line bg-surface" />
      ) : isWaiting(docs) ? (
        <Loading label="Loading review queue" retrying={docs.failureCount > 0 && docs.isFetching}><TableSkeleton rows={6} cols={5} /></Loading>
      ) : !docs.data?.length ? (
        <EmptyState title="All caught up" description="No documents waiting. New photos from Telegram or the web upload land here." />
      ) : (
        <div className="overflow-hidden rounded-panel border border-line bg-surface">
          <table className="w-full text-[13px]">
            <thead className="bg-muted text-left text-[11.5px] font-semibold tracking-wide text-fg-2 uppercase">
              <tr>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Document</th>
                <th className="hidden px-3 py-2 md:table-cell">Channel</th>
                <th className="hidden px-3 py-2 lg:table-cell">Submitted by</th>
                <th className="px-3 py-2">Checks</th>
                <th className="px-3 py-2 text-right">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {docs.data.map((d) => (
                <QueueRow key={d.id} d={d} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  )
}

function QueueRow({ d }: { d: DocumentSummary }) {
  const ch = CHANNEL[d.sourceChannel]
  const navigate = useNavigate()
  const open = () => void navigate({ to: '/review/$documentId', params: { documentId: d.id } })
  return (
    <tr className="cursor-pointer hover:bg-(--grid-row-hover)" onClick={open}>
      <td className="px-3 py-2.5">
        <StatusPill status={d.status} />
      </td>
      <td className="px-3 py-2.5">
        <Link to="/review/$documentId" params={{ documentId: d.id }} className="font-medium text-fg hover:text-accent" onClick={(e) => e.stopPropagation()}>
          {d.recordLabel ?? TYPE[d.docType]}
        </Link>
        <span className="block text-xs text-fg-3">
          {TYPE[d.docType]}
          {d.originalFilename && ` · ${d.originalFilename}`}
        </span>
      </td>
      <td className="hidden px-3 py-2.5 md:table-cell">
        <span className="inline-flex items-center gap-1.5 text-fg-2">
          <ch.icon className="size-3.5" /> {ch.label}
        </span>
      </td>
      <td className="hidden px-3 py-2.5 text-fg-2 lg:table-cell">{d.submittedBy}</td>
      <td className="px-3 py-2.5">
        <span className="flex flex-wrap gap-1">
          {d.duplicateOf && <span className="rounded-full bg-error-bg px-1.5 text-[11px] text-error" title={`Possible duplicate of ${d.duplicateOf.label}`}>possible duplicate</span>}
          {d.heldReason === 'monthly_limit' && <span className="rounded-full bg-review-bg px-1.5 text-[11px] text-review">held · scan limit</span>}
          {d.lowConfidenceFields > 0 && <span className="rounded-full bg-review-bg px-1.5 text-[11px] text-review">{d.lowConfidenceFields} low-confidence</span>}
          {d.openFlags > 0 && <span className={cn('rounded-full px-1.5 text-[11px]', 'bg-error-bg text-error')}>{d.openFlags} flags</span>}
          {!d.lowConfidenceFields && !d.openFlags && d.status === 'needs_review' && <span className="text-[11px] text-fg-3">clean</span>}
        </span>
      </td>
      <td className="px-3 py-2.5 text-right text-xs whitespace-nowrap text-fg-3" title={d.createdAt}>
        {age(d.createdAt)}
      </td>
    </tr>
  )
}
