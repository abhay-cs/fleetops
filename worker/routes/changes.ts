import { Hono } from 'hono'
import type { AppEnv } from '../auth/access'

export interface ChangesResponse {
  cursor: number
  topics: string[]
  /** The fleet's cursor is older than the retained log: refresh everything once. */
  resync?: boolean
}

export const changeRoutes = new Hono<AppEnv>()

/** "Anything since my cursor?" One indexed read; the answer is usually empty.
 *  The cursor falls back to the AUTOINCREMENT sequence so an emptied (pruned) log doesn't rewind it to 0. */
changeRoutes.get('/changes', async (c) => {
  const db = c.env.DB
  const sinceRaw = c.req.query('since')
  if (sinceRaw === undefined || sinceRaw === '') {
    const r = await db.prepare(`SELECT COALESCE(MAX(id), (SELECT seq FROM sqlite_sequence WHERE name = 'change_log'), 0) AS cursor FROM change_log`).first<{ cursor: number }>()
    return c.json({ cursor: r?.cursor ?? 0, topics: [] } satisfies ChangesResponse)
  }
  const since = Number(sinceRaw)
  if (!Number.isInteger(since) || since < 0) return c.json({ error: 'since must be a non-negative integer' }, 400)
  const r = await db
    .prepare(
      `SELECT (SELECT COALESCE(MAX(id), (SELECT seq FROM sqlite_sequence WHERE name = 'change_log'), 0) FROM change_log) AS cursor,
              (SELECT MIN(id) FROM change_log) AS oldest,
              (SELECT group_concat(topic) FROM (SELECT DISTINCT topic FROM change_log WHERE id > ?1)) AS topics`,
    )
    .bind(since)
    .first<{ cursor: number; oldest: number | null; topics: string | null }>()
  const cursor = r?.cursor ?? 0
  // Pruned past the fleet's cursor (or the log was reset): it may have missed changes.
  if ((r?.oldest != null && since > 0 && since < r.oldest - 1) || since > cursor) return c.json({ cursor, topics: [], resync: true } satisfies ChangesResponse)
  return c.json({ cursor, topics: r?.topics ? r.topics.split(',') : [] } satisfies ChangesResponse)
})
