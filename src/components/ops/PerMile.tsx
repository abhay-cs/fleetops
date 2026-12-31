import { formatMinor } from '@shared/format'
import { moneyPerMile } from '@shared/tripLink'
import type { Money } from '@shared/types'
import { cn } from '~/lib/utils'

/** "$3.10/mi" for a price over some miles, in CAD or the original currency (the global toggle). "—" without miles. */
export function PerMile({ money, miles, mode, className }: { money: Money; miles: number | null | undefined; mode: 'cad' | 'orig'; className?: string }) {
  const v = moneyPerMile(money, miles, mode)
  if (!v) return <span className={cn('text-fg-3', className)}>—</span>
  return (
    <span className={cn('num whitespace-nowrap', className)}>
      {formatMinor(Math.round(v.minor), v.currency)}/mi
      {v.currency === 'USD' && <span className="ml-1 text-[10px] font-semibold text-info">USD</span>}
    </span>
  )
}

/** The same figure as text, for exports and toasts. */
export function perMileText(money: Money, miles: number | null | undefined, mode: 'cad' | 'orig'): string {
  const v = moneyPerMile(money, miles, mode)
  return v ? `${formatMinor(Math.round(v.minor), v.currency)}/mi${v.currency === 'USD' ? ' USD' : ''}` : '—'
}
