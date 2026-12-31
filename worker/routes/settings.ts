// Settings the office can change: where trip numbers start, and the fleet fuel-efficiency target (km/L). Dispatch issues the trip number (the driver copies it onto
// the envelope), and it continues from the fleet's last number, which lived in an Excel sheet until now.
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth/access'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'

export const settingsRoutes = new Hono<AppEnv>()

async function tripNumbers(db: D1Database) {
  const [start, max] = await db.batch([
    db.prepare(`SELECT value FROM app_settings WHERE key = 'first_trip_number'`),
    db.prepare(`SELECT MAX(seq) AS n FROM dispatches`),
  ])
  const first = (start!.results[0] as { value: string } | undefined)?.value
  const last = (max!.results[0] as { n: number | null } | undefined)?.n ?? 0
  const firstTripNumber = first ? Number(first) : null
  return { firstTripNumber, lastIssued: last || null, next: Math.max(last + 1, firstTripNumber ?? 1) }
}

settingsRoutes.get('/settings/trip-numbers', async (c) => c.json(await tripNumbers(c.env.DB)))

/** Say what the fleet's last trip number was; the next dispatch gets the one after it. */
settingsRoutes.put('/settings/trip-numbers', async (c) => {
  const body = z.object({ lastNumberUsed: z.number().int().min(0).max(9_999_999) }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Enter the last trip number used, as a whole number.' }, 422)
  const db = c.env.DB
  const first = body.data.lastNumberUsed + 1
  await db.batch([
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('first_trip_number', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(String(first)),
    changeStmt(db, 'dispatch'),
  ])
  return c.json(await tripNumbers(db))
})

/** The fleet fuel-efficiency target the office picked (km/L), 3 until they change it. */
export const DEFAULT_FUEL_TARGET_KM_PER_L = 3
export const FUEL_TARGET_RANGE = { min: 1.5, max: 5, step: 0.1 } as const

export async function fuelTargetKmPerL(db: D1Database): Promise<number> {
  const row = await db.prepare(`SELECT value FROM app_settings WHERE key = 'fuel_target_km_per_l'`).first<{ value: string }>()
  const n = row ? Number(row.value) : NaN
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FUEL_TARGET_KM_PER_L
}

settingsRoutes.get('/settings/fuel-target', async (c) => c.json({ kmPerL: await fuelTargetKmPerL(c.env.DB), default: DEFAULT_FUEL_TARGET_KM_PER_L, ...FUEL_TARGET_RANGE }))

/** Change the fleet target. Logged like any other correction, so the history shows who moved it and from what. */
settingsRoutes.put('/settings/fuel-target', async (c) => {
  const body = z.object({ kmPerL: z.number() }).safeParse(await c.req.json().catch(() => null))
  const { min, max } = FUEL_TARGET_RANGE
  if (!body.success || !Number.isFinite(body.data.kmPerL) || body.data.kmPerL < min || body.data.kmPerL > max)
    return c.json({ error: `Pick a target between ${min.toFixed(1)} and ${max.toFixed(1)} km/L.` }, 422)
  const value = Math.round(body.data.kmPerL * 10) / 10
  const db = c.env.DB
  const before = await fuelTargetKmPerL(db)
  await db.batch([
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('fuel_target_km_per_l', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(String(value)),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'app_settings', 'fuel_target_km_per_l', 'kmPerL', ?, ?, ?)`)
      .bind(uuidv7(), String(before), String(value), c.get('user').email),
    changeStmt(db, 'telematics'),
    changeStmt(db, 'trips'),
  ])
  return c.json({ kmPerL: value, default: DEFAULT_FUEL_TARGET_KM_PER_L, ...FUEL_TARGET_RANGE })
})

/**
 * Orders: the order screens are behind this switch until they are switched on. Off: Dispatch looks
 * as before (every trip still gets its order underneath). Logged like the fuel target.
 */
export async function ordersEnabled(db: D1Database): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM app_settings WHERE key = 'orders_ui'`).first<{ value: string }>()
  return row?.value === 'on'
}

settingsRoutes.get('/settings/orders', async (c) => c.json({ enabled: await ordersEnabled(c.env.DB) }))

settingsRoutes.put('/settings/orders', async (c) => {
  const body = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Turn orders on or off.' }, 422)
  const db = c.env.DB
  const before = await ordersEnabled(db)
  const value = body.data.enabled ? 'on' : 'off'
  await db.batch([
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('orders_ui', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(value),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'app_settings', 'orders_ui', 'enabled', ?, ?, ?)`)
      .bind(uuidv7(), before ? 'on' : 'off', value, c.get('user').email),
    changeStmt(db, 'dispatch'),
  ])
  return c.json({ enabled: body.data.enabled })
})
