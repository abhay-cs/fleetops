import { AlertOctagon, AlertTriangle, Info } from 'lucide-react'
import { ruleLabel } from '@shared/ruleLabels'
import type { Severity } from '@shared/types'
import { cn } from '~/lib/utils'
import { toneClass } from './StatusPill'

const SEVERITY = {
  error: { icon: AlertOctagon, tone: 'error' as const, text: 'text-error', label: 'Error' },
  warning: { icon: AlertTriangle, tone: 'review' as const, text: 'text-review', label: 'Warning' },
  info: { icon: Info, tone: 'info' as const, text: 'text-info', label: 'Info' },
}

export function SeverityIcon({ severity, className }: { severity: Severity; className?: string }) {
  const s = SEVERITY[severity]
  const Icon = s.icon
  return <Icon className={cn('size-3.5 shrink-0', s.text, className)} aria-label={s.label} />
}

export function FlagChip({ rule, severity, className }: { rule: string; severity: Severity; className?: string }) {
  const s = SEVERITY[severity]
  const Icon = s.icon
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium whitespace-nowrap', toneClass[s.tone], className)}>
      <Icon className="size-3" aria-hidden />
      {ruleLabel(rule)}
    </span>
  )
}

/** Compact count for grid cells. */
export function FlagCount({ count }: { count: number }) {
  if (!count) return null
  return (
    <span className="inline-flex h-4 min-w-4 items-center justify-center gap-0.5 rounded-full bg-review-bg px-1 text-[10px] font-semibold text-review" title={`${count} open flag${count > 1 ? 's' : ''}`}>
      <AlertTriangle className="size-2.5" aria-hidden />
      {count}
    </span>
  )
}
