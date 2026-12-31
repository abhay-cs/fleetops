// Monthly cap on what reading photos with a model may cost. The default is US$14.50 a month;
// the count limits (capture_limits) stop a runaway, this stops the money. Over the cap a photo is still saved and waits
// (held), exactly like a photo over the scan count.
export const DEFAULT_BUDGET_USD = 14.5

/** The month's cap in US dollars: MODEL_BUDGET_USD when set to a positive number, else the default. */
export function budgetUsd(env: { MODEL_BUDGET_USD?: string }): number {
  const n = Number(env.MODEL_BUDGET_USD)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUDGET_USD
}

/** US dollars spent on photo reads this calendar month (UTC). */
export async function monthSpendUsd(db: D1Database): Promise<number> {
  const row = await db.prepare(`SELECT COALESCE(SUM(cost_micro), 0) AS micro FROM extractions WHERE created_at >= strftime('%Y-%m-01T00:00:00.000Z', 'now')`).first<{ micro: number }>()
  return (row?.micro ?? 0) / 1_000_000
}

export async function overBudget(env: { DB: D1Database; MODEL_BUDGET_USD?: string }): Promise<boolean> {
  return (await monthSpendUsd(env.DB)) >= budgetUsd(env)
}
