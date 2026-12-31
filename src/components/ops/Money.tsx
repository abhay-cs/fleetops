import { formatMinor, formatRate, moneyDisplay } from '@shared/format'
import type { Money as MoneyBlock } from '@shared/types'
import { Tooltip } from '@/registry/components/tooltip/tooltip'
import { cn } from '~/lib/utils'

/**
 * Dual CAD / original money. Shows whichever the global toggle selects; the tooltip explains the conversion
 * (original amount, Bank of Canada rate, the rate date actually used, provisional or assumed).
 */
export function Money({ money, mode, className }: { money: MoneyBlock; mode: 'cad' | 'orig'; className?: string }) {
  const { text } = moneyDisplay(money, mode)
  if (money.amountOriginalMinor == null) return <span className={cn('text-fg-3', className)}>—</span>

  const converted = money.currencyOriginal === 'USD'
  const assumed = money.currencySource === 'assumed'
  const needsTip = converted || assumed
  const value = (
    <span
      className={cn(
        'num inline-flex items-center gap-1 whitespace-nowrap',
        assumed && 'underline decoration-review decoration-dotted underline-offset-4',
        className,
      )}
      tabIndex={needsTip ? 0 : undefined}
    >
      {text}
      {converted && mode === 'cad' && <span className="rounded bg-info-bg px-1 text-[10px] font-semibold text-info">USD</span>}
      {money.fxProvisional && <span className="text-[10px] font-semibold text-review" aria-label="provisional rate">P</span>}
    </span>
  )
  if (!needsTip) return value
  return (
    <Tooltip
      content={
        <span className="block max-w-64 space-y-0.5 text-left text-xs leading-snug">
          {converted ? (
            <>
              <span className="block">
                Original <b className="num">{formatMinor(money.amountOriginalMinor, 'USD')} USD</b>
              </span>
              <span className="block">
                × {formatRate(money.fxRateMicro)} (Bank of Canada, {money.fxRateDate}) = <b className="num">{formatMinor(money.amountCadMinor)}</b>
              </span>
              {money.fxProvisional && <span className="block">Provisional: today's rate isn't published yet; it'll be refreshed.</span>}
            </>
          ) : null}
          {assumed && <span className="block">No currency was written, so CAD was assumed.</span>}
        </span>
      }
    >
      {value}
    </Tooltip>
  )
}
