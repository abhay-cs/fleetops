import type { ReactNode } from 'react'
import { SearchField } from '@/registry/components/search-field/search-field'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'

export type StatusFilter = 'all' | 'needs_review' | 'draft' | 'approved'

export function GridToolbar({
  q,
  onQ,
  status,
  onStatus,
  counts,
  children,
}: {
  q: string
  onQ: (v: string) => void
  status: StatusFilter
  onStatus: (s: StatusFilter) => void
  counts: Record<StatusFilter, number>
  children?: ReactNode
}) {
  const badge = (n: number) => <span className="ml-1 text-[11px] opacity-60 tabular">{n.toLocaleString()}</span>
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-full sm:w-72 [&_label]:sr-only">
        <SearchField label="Search rows" placeholder="Search any column…" value={q} onValueChange={onQ} />
      </div>
      <SegmentedControl
        label="Review status"
        value={status}
        onValueChange={(v) => onStatus(v as StatusFilter)}
        options={[
          { value: 'all', label: 'All', accessory: badge(counts.all) },
          { value: 'needs_review', label: 'Needs review', accessory: badge(counts.needs_review) },
          { value: 'draft', label: 'Draft', accessory: badge(counts.draft) },
          { value: 'approved', label: 'Approved', accessory: badge(counts.approved) },
        ]}
      />
      {children}
    </div>
  )
}

export function countByStatus<T extends { reviewStatus: string }>(rows: T[] | undefined): Record<StatusFilter, number> {
  const c = { all: 0, needs_review: 0, draft: 0, approved: 0 }
  for (const r of rows ?? []) {
    c.all++
    c[r.reviewStatus as Exclude<StatusFilter, 'all'>]++
  }
  return c
}
