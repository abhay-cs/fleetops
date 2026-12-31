import { Link } from '@tanstack/react-router'
import { CheckCircle2, ChevronRight } from 'lucide-react'
import type { AttentionItem } from '@shared/types'
import { SeverityIcon } from '~/components/ops/FlagChip'
import { ListSkeleton, Loading } from '~/components/ops/Loading'
import { cn } from '~/lib/utils'

/** Ranked "needs attention" list: errors first, then the biggest piles. Each row opens the record. */
export function NeedsAttentionList({ items, loading, limit }: { items?: AttentionItem[]; loading?: boolean; limit?: number }) {
  if (loading || !items)
    return (
      <Loading label="Loading items that need attention">
        <ListSkeleton rows={limit ? Math.min(limit, 6) : 6} />
      </Loading>
    )
  if (!items.length)
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
        <CheckCircle2 className="size-6 text-approved" />
        <p className="font-medium">Nothing needs attention</p>
        <p className="text-xs text-fg-3">Every record in range is reviewed and no flags are open.</p>
      </div>
    )
  const shown = limit ? items.slice(0, limit) : items
  return (
    <ol className="divide-y divide-line-subtle">
      {shown.map((it, i) => (
        <li key={it.id}>
          <Link
            to={it.to}
            params={it.params as never}
            search={((prev: Record<string, unknown>) => ({ ...prev, ...it.search })) as never}
            className="group flex items-start gap-3 px-4 py-2.5 hover:bg-muted focus-visible:bg-muted"
          >
            <span className="mt-0.5 w-4 text-right text-[11px] text-fg-3 tabular">{i + 1}</span>
            <SeverityIcon severity={it.severity} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className={cn('block text-[13px] font-medium text-fg', it.severity === 'error' && 'text-error')}>{it.title}</span>
              <span className="block truncate text-xs text-fg-3">{it.detail}</span>
            </span>
            <ChevronRight className="mt-0.5 size-4 shrink-0 text-fg-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          </Link>
        </li>
      ))}
    </ol>
  )
}
