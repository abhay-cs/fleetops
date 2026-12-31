// Change log for live updates (migration 0003). Every write that other screens should notice records a topic.
export const CHANGE_TOPICS = ['work_orders', 'purchase_orders', 'documents', 'flags', 'units', 'live', 'telematics', 'samsara', 'vendors', 'fx', 'dispatch', 'drivers', 'mechanics', 'fuel', 'trips'] as const
export type ChangeTopic = (typeof CHANGE_TOPICS)[number]

/** INSERT for one change: add it to the same db.batch() as the write it describes, so both commit together. */
export function changeStmt(db: D1Database, topic: ChangeTopic, recordId: string | null = null): D1PreparedStatement {
  return db.prepare(`INSERT INTO change_log (topic, record_id) VALUES (?, ?)`).bind(topic, recordId)
}

/** For writes that don't run in a batch (e.g. after a sync job finished). */
export async function recordChanges(db: D1Database, topics: readonly ChangeTopic[]): Promise<void> {
  if (topics.length) await db.batch(topics.map((t) => changeStmt(db, t)))
}

/** Daily: keep two days. Clients with an older cursor get `resync`. */
export async function pruneChanges(db: D1Database): Promise<void> {
  await db.prepare(`DELETE FROM change_log WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')`).run()
}
