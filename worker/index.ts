import { Hono } from 'hono'
import { blockDemoWrites, requireAccess, type AppEnv } from './auth/access'
import { handleQueue, handleScheduled } from './jobs/scheduled'
import { changeRoutes } from './routes/changes'
import { dashboardRoutes } from './routes/dashboard'
import { documentRoutes } from './routes/documents'
import { placesRoutes } from './routes/places'
import { dispatchRoutes } from './routes/dispatch'
import { orderRoutes } from './routes/orders'
import { driverRoutes } from './routes/drivers'
import { fxRoutes } from './routes/fx'
import { mechanicRoutes } from './routes/mechanics'
import { samsaraRoutes } from './routes/samsara'
import { telegramRoutes } from './routes/telegram'
import { telematics } from './routes/telematics'
import { unitRoutes } from './routes/units'
import { workOrderRoutes } from './routes/workOrders'
import { purchaseOrderRoutes } from './routes/purchaseOrders'
import { flagRoutes } from './routes/flags'
import { fuelPriceRoutes } from './routes/fuelPrices'
import { fuelRoutes } from './routes/fuel'
import { tripRoutes } from './routes/trips'
import { monthlyRoutes } from './routes/monthly'
import { settingsRoutes } from './routes/settings'
import { SamsaraError } from './samsara/client'
import type { QueueMessage } from './jobs/scheduled'

export const app = new Hono<AppEnv>().basePath('/api')

// First, so it also covers the webhook below.
app.use('*', blockDemoWrites)

// The Telegram webhook authenticates with Telegram's secret-token header instead of Access (routes/telegram.ts).
app.use('*', async (c, next) => {
  if (c.req.path.startsWith('/api/telegram/')) return next()
  return requireAccess(c, next)
})

app.get('/health', async (c) => {
  try {
    await c.env.DB.prepare('SELECT 1').first()
    return c.json({ ok: true, db: 'ok' })
  } catch (err) {
    console.error(JSON.stringify({ route: 'health', error: String(err) }))
    return c.json({ ok: false, db: 'error' }, 503)
  }
})

app.get('/me', (c) => c.json({ email: c.get('user').email, ...(c.env.ENVIRONMENT === 'demo' ? { demo: true } : {}) }))

app.route('/', changeRoutes)
app.route('/', documentRoutes)
app.route('/', telematics)
app.route('/', unitRoutes)
app.route('/', workOrderRoutes)
app.route('/', purchaseOrderRoutes)
app.route('/', flagRoutes)
app.route('/', samsaraRoutes)
app.route('/', placesRoutes)
app.route('/', dispatchRoutes)
app.route('/', orderRoutes)
app.route('/', driverRoutes)
app.route('/', mechanicRoutes)
app.route('/', fxRoutes)
app.route('/', fuelPriceRoutes)
app.route('/', fuelRoutes)
app.route('/', tripRoutes)
app.route('/', monthlyRoutes)
app.route('/', settingsRoutes)
app.route('/', dashboardRoutes)
app.route('/', telegramRoutes)

app.onError((err, c) => {
  if (err instanceof SamsaraError) {
    // Never echo the upstream body (it can include identifiers); status and path are enough to act on.
    console.error(JSON.stringify({ route: c.req.path, samsaraStatus: err.status, samsaraPath: err.path }))
    const status = err.status === 0 ? 503 : 502
    const hint = err.status === 0 ? err.message : err.status === 401 ? 'Samsara rejected the token.' : err.status === 403 ? 'The Samsara token is missing a scope for this data.' : `Samsara error ${err.status}.`
    return c.json({ error: hint }, status)
  }
  console.error(JSON.stringify({ route: c.req.path, error: String(err).slice(0, 300) }))
  return c.json({ error: 'internal_error' }, 500)
})

app.notFound((c) => c.json({ error: 'not_found' }, 404))

export default {
  fetch: app.fetch,
  scheduled: (controller, env, ctx) => ctx.waitUntil(handleScheduled(controller, env)),
  queue: (batch, env) => handleQueue(batch, env),
} satisfies ExportedHandler<Env, QueueMessage>
