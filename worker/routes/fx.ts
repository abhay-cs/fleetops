// Bank of Canada USD/CAD: the latest rate for the top bar, and a manual "sync now" (also runs on the weekday cron).
import { Hono } from 'hono'
import type { AppEnv } from '../auth/access'
import { fxLatest, FxSyncError, syncFxRates } from '../jobs/fx'

export const fxRoutes = new Hono<AppEnv>()

fxRoutes.get('/fx/latest', async (c) => {
  const latest = await fxLatest(c.env.DB)
  return latest ? c.json(latest) : c.json({ error: 'No exchange rates yet: run the Bank of Canada sync.' }, 404)
})

/** Fetch every rate published since the last one stored (the first run backfills from 2024). Safe to repeat. */
fxRoutes.post('/fx/sync', async (c) => {
  try {
    const stored = await syncFxRates(c.env.DB)
    return c.json({ ok: true, stored, latest: await fxLatest(c.env.DB) })
  } catch (err) {
    if (err instanceof FxSyncError) return c.json({ error: err.message }, 502)
    throw err
  }
})
