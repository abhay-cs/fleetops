import { AlertTriangle, CheckCircle2, CircleDashed, Clock3, Loader2, XCircle } from 'lucide-react'
import type { ComponentType } from 'react'
import { cn } from '~/lib/utils'

type Tone = 'draft' | 'review' | 'approved' | 'error' | 'info'

const STATUS: Record<string, { label: string; tone: Tone; icon: ComponentType<{ className?: string }> }> = {
  draft: { label: 'Draft', tone: 'draft', icon: CircleDashed },
  needs_review: { label: 'Needs review', tone: 'review', icon: AlertTriangle },
  approved: { label: 'Approved', tone: 'approved', icon: CheckCircle2 },
  received: { label: 'Received', tone: 'info', icon: Clock3 },
  extracting: { label: 'Extracting', tone: 'info', icon: Loader2 },
  rejected: { label: 'Rejected', tone: 'draft', icon: XCircle },
  failed: { label: 'Failed', tone: 'error', icon: XCircle },
  issued: { label: 'Pre-issued', tone: 'draft', icon: CircleDashed },
}

export const toneClass: Record<Tone, string> = {
  draft: 'bg-draft-bg text-draft',
  review: 'bg-review-bg text-review',
  approved: 'bg-approved-bg text-approved',
  error: 'bg-error-bg text-error',
  info: 'bg-info-bg text-info',
}

/** Review and document status. Colour is never the only signal: every pill has an icon and a word. */
export function StatusPill({ status, compact = false, className }: { status: string; compact?: boolean; className?: string }) {
  const s = STATUS[status] ?? { label: status, tone: 'draft' as const, icon: CircleDashed }
  const Icon = s.icon
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium leading-none whitespace-nowrap',
        toneClass[s.tone],
        className,
      )}
      title={compact ? s.label : undefined}
    >
      <Icon className={cn('size-3', status === 'extracting' && 'animate-spin')} aria-hidden />
      {compact ? <span className="sr-only">{s.label}</span> : s.label}
    </span>
  )
}
