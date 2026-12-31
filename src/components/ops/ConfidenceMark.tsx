import { cn } from '~/lib/utils'

export const LOW_CONFIDENCE = 0.7
/** Below this a value is more likely wrong than right: red, not amber. */
export const VERY_LOW_CONFIDENCE = 0.4

/** Border/text tone for an input holding a read value: nothing when confident, amber when low, red when very low. */
export function confidenceTone(confidence: number | null | undefined): string {
  if (confidence == null || confidence >= LOW_CONFIDENCE) return ''
  return confidence < VERY_LOW_CONFIDENCE ? 'border-error bg-error-bg/30' : 'border-review bg-review-bg/30'
}

/** Small meter for model confidence. Low confidence is amber; the number is always shown in text for screen readers. */
export function ConfidenceMark({ confidence, className }: { confidence: number | null; className?: string }) {
  if (confidence == null) return null
  const pct = Math.round(confidence * 100)
  const low = confidence < LOW_CONFIDENCE
  const veryLow = confidence < VERY_LOW_CONFIDENCE
  return (
    <span className={cn('inline-flex items-center gap-1 text-[11px] tabular', veryLow ? 'text-error' : low ? 'text-review' : 'text-fg-3', className)} title={`Confidence ${pct}%: how sure the reading (and the match to your lists) is`}>
      <span className="relative h-1.5 w-6 overflow-hidden rounded-full bg-line" aria-hidden>
        <span className={cn('absolute inset-y-0 left-0 rounded-full', veryLow ? 'bg-error' : low ? 'bg-review' : 'bg-approved')} style={{ width: `${pct}%` }} />
      </span>
      {pct}%<span className="sr-only"> confidence{low ? ', low' : ''}</span>
    </span>
  )
}
