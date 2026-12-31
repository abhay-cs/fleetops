import { CalendarClock } from 'lucide-react'
import { daysBetween, isoDate } from '@shared/format'
import { cn } from '~/lib/utils'
import { toneClass } from './StatusPill'

/** Safety / plate expiry: red when overdue, amber within 30 days, quiet otherwise. */
export function ExpiryBadge({ date, label = 'Safety', className }: { date: string | null; label?: string; className?: string }) {
  if (!date) return <span className="text-fg-3">—</span>
  const days = daysBetween(isoDate(new Date()), date)
  const tone = days < 0 ? 'error' : days <= 30 ? 'review' : null
  const text = days < 0 ? `${label} overdue` : days <= 30 ? `${label} in ${days}d` : date
  return (
    <span
      className={cn(
        'num inline-flex items-center gap-1 whitespace-nowrap text-xs',
        tone && cn('rounded-full px-1.5 py-0.5 font-sans font-medium', toneClass[tone]),
        className,
      )}
      title={`${label} due ${date}`}
    >
      {tone && <CalendarClock className="size-3" aria-hidden />}
      {text}
    </span>
  )
}
