// The one CAD conversion, shared by the Worker (`worker/lib/money.ts`) and the Excel import script.
// Integer maths only: minor units × micro-rate. The caller looks up the rate; this decides what to do with it.
import type { Currency, Money } from './types'

/** The USD/CAD rate picked for a date: the latest published on or before it, and the newest rate known overall. */
export interface PickedRate {
  rateMicro: number
  /** Date of the rate actually used (earlier than the transaction on weekends and holidays). */
  day: string
  /** Newest synced rate date; a transaction after it is provisional. */
  latest: string
}

/** Rates sorted by date ascending. Returns null when no rate is on or before the date (or the date is missing and the list is empty). */
export function pickRate(rates: readonly { date: string; rateMicro: number }[], date: string | null): PickedRate | null {
  if (!rates.length) return null
  const day = date ?? '9999-12-31'
  let lo = 0
  let hi = rates.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (rates[mid]!.date <= day) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (found < 0) return null
  return { rateMicro: rates[found]!.rateMicro, day: rates[found]!.date, latest: rates[rates.length - 1]!.date }
}

/** Money block for an amount: CAD as is, USD at the picked rate. No rate → the CAD amount stays empty (caller flags it). */
export function toCadMoney(
  amountMinor: number | null,
  currency: Currency | null,
  source: Money['currencySource'],
  date: string | null,
  rate: PickedRate | null,
): Money {
  const base: Money = {
    amountOriginalMinor: amountMinor,
    currencyOriginal: amountMinor == null ? null : currency,
    currencySource: amountMinor == null ? null : source,
    amountCadMinor: null,
    fxRateMicro: null,
    fxRateDate: null,
    fxProvisional: false,
  }
  if (amountMinor == null || currency == null) return base
  if (currency === 'CAD') return { ...base, amountCadMinor: amountMinor, fxRateMicro: 1_000_000 }
  if (!rate) return base
  return {
    ...base,
    amountCadMinor: Math.round((amountMinor * rate.rateMicro) / 1_000_000),
    fxRateMicro: rate.rateMicro,
    fxRateDate: rate.day,
    // A weekend or holiday uses the earlier published rate for good. Only a date past the newest synced rate is provisional.
    fxProvisional: date != null && rate.latest < date,
  }
}
