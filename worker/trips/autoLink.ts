// Auto-linking envelopes to dispatches by exact trip number, in all three orders: the envelope is read after
// the dispatch exists (extraction/tripSheet.ts), the dispatch is saved after the envelope came in (routes/dispatch.ts),
// and a trip number is corrected at review (routes/trips.ts). The rules are shared/tripLink.ts (relinkByNumber,
// envelopeForDispatch). Approved envelopes are never changed, and a dispatch sits on one envelope only (unique index).
import { dispatchNumber } from '../../shared/dispatch'
import { envelopeForDispatch, relinkByNumber, sameTripNumber } from '../../shared/tripLink'
import { changeStmt } from '../lib/changes'

const strip = (n: string) => n.replace(/^\s*(trip|t)?\s*#?\s*/i, '').trim()

/** Dispatches whose number is written on the envelope and that no other envelope carries yet. */
export async function freeDispatchesFor(db: D1Database, tripNumbers: string[]): Promise<{ id: string; number: string }[]> {
  const seqs = [...new Set(tripNumbers.map(strip).filter((n) => /^\d{1,9}$/.test(n)).map(Number))]
  if (!seqs.length) return []
  const { results } = await db
    .prepare(`SELECT d.id, d.seq FROM dispatches d WHERE d.seq IN (${seqs.map(() => '?').join(',')}) AND d.id NOT IN (SELECT dispatch_id FROM trip_dispatches) ORDER BY d.seq`)
    .bind(...seqs)
    .all<{ id: string; seq: number }>()
  return results.map((d) => ({ id: d.id, number: dispatchNumber(d.seq) })).filter((d) => tripNumbers.some((n) => sameTripNumber(n, d.number)))
}

/**
 * After an envelope's trip numbers change: drop links made by a number that is gone, add free dispatches whose number is
 * now on it. Links a person confirmed stay. Returns the statements for the caller's batch (empty when nothing changes).
 */
export async function relinkTripStmts(db: D1Database, tripId: string, tripNumbers: string[]): Promise<D1PreparedStatement[]> {
  const { results: links } = await db
    .prepare(`SELECT td.dispatch_id AS dispatchId, d.seq, td.linked_by AS linkedBy FROM trip_dispatches td JOIN dispatches d ON d.id = td.dispatch_id WHERE td.trip_id = ?`)
    .bind(tripId)
    .all<{ dispatchId: string; seq: number; linkedBy: 'trip_number' | 'confirmed' }>()
  const { add, drop } = relinkByNumber(
    tripNumbers,
    links.map((l) => ({ dispatchId: l.dispatchId, number: dispatchNumber(l.seq), linkedBy: l.linkedBy })),
    await freeDispatchesFor(db, tripNumbers),
  )
  if (!add.length && !drop.length) return []
  return [
    ...drop.map((id) => db.prepare(`DELETE FROM trip_dispatches WHERE trip_id = ? AND dispatch_id = ?`).bind(tripId, id)),
    ...add.map((id) => db.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES (?, ?, 'trip_number')`).bind(tripId, id)),
    changeStmt(db, 'dispatch'),
  ]
}

/**
 * A dispatch was just saved: link it to the one envelope still open for review that carries its number. Returns that
 * trip's id, or null when there is none, several, or another envelope took the dispatch first.
 */
export async function linkDispatchToEnvelope(db: D1Database, dispatchId: string): Promise<string | null> {
  const d = await db.prepare(`SELECT seq FROM dispatches WHERE id = ? AND id NOT IN (SELECT dispatch_id FROM trip_dispatches)`).bind(dispatchId).first<{ seq: number }>()
  if (!d) return null
  const number = dispatchNumber(d.seq)
  // Narrow in SQL (numbers containing the digits), decide with the shared rule ("#7123" and "T 7123" are 7123).
  const { results } = await db
    .prepare(
      `SELECT t.id, t.review_status AS status, n.number FROM trip_numbers n JOIN trips t ON t.id = n.trip_id
        WHERE n.trip_id IN (SELECT trip_id FROM trip_numbers WHERE number LIKE ?)`,
    )
    .bind(`%${number}%`)
    .all<{ id: string; status: string; number: string }>()
  const trips = new Map<string, { id: string; tripNumbers: string[]; approved: boolean }>()
  for (const r of results) {
    const t = trips.get(r.id) ?? { id: r.id, tripNumbers: [], approved: r.status === 'approved' }
    t.tripNumbers.push(r.number)
    trips.set(r.id, t)
  }
  const tripId = envelopeForDispatch(number, [...trips.values()])
  if (!tripId) return null
  try {
    await db.batch([
      db.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES (?, ?, 'trip_number')`).bind(tripId, dispatchId),
      changeStmt(db, 'trips', tripId),
      changeStmt(db, 'dispatch', dispatchId),
    ])
  } catch (err) {
    if (/UNIQUE/i.test(String(err)) && /trip_dispatches/i.test(String(err))) return null
    throw err
  }
  return tripId
}
