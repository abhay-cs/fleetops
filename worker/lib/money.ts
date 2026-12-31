// Money block for a record: original amount + currency, CAD amount frozen at the BoC rate of the transaction date.
import { type PickedRate, toCadMoney } from '../../shared/fx'
import type { Currency, Money } from '../../shared/types'

/** Latest USD/CAD rate on or before the date, plus the newest synced rate date. */
async function fxFor(db: D1Database, date: string | null): Promise<PickedRate | null> {
  return db
    .prepare(
      `SELECT rate_micro AS rateMicro, rate_date AS day, (SELECT MAX(rate_date) FROM fx_rates WHERE pair = 'USDCAD') AS latest
         FROM fx_rates WHERE pair = 'USDCAD' AND rate_date <= ? ORDER BY rate_date DESC LIMIT 1`,
    )
    .bind(date ?? '9999-12-31')
    .first<PickedRate>()
}

export async function moneyFor(
  db: D1Database,
  amountMinor: number | null,
  currency: Currency | null,
  source: Money['currencySource'],
  date: string | null,
): Promise<Money> {
  const needsRate = amountMinor != null && currency === 'USD'
  return toCadMoney(amountMinor, currency, source, date, needsRate ? await fxFor(db, date) : null)
}
