// Turns a record into claims, verifies them, and replaces the record's open verifier flags in data_flags.
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { verifyClaims, VERIFIER_RULES } from './rules'
import type { Claim, EvidenceProvider, Finding } from './types'

/** Claim builders per record table. Trip sheets and fuel entries add theirs here when their tables exist. */
export const claimBuilders: Record<string, (db: D1Database, id: string) => Promise<Claim[]>> = {
  async work_orders(db, id) {
    const wo = await db
      .prepare(
        `SELECT w.opened_on AS openedOn, w.odometer, w.odometer_unit AS odometerUnit,
                (SELECT json_group_array(unit_id) FROM work_order_units x WHERE x.work_order_id = w.id) AS unitIds
           FROM work_orders w WHERE w.id = ?`,
      )
      .bind(id)
      .first<{ openedOn: string | null; odometer: number | null; odometerUnit: string | null; unitIds: string }>()
    if (!wo?.openedOn || wo.odometer == null) return []
    const unitIds = JSON.parse(wo.unitIds || '[]') as string[]
    if (unitIds.length !== 1) return [] // several units: the odometer can't be attributed
    const km = wo.odometerUnit === 'mi' ? wo.odometer * 1.609344 : wo.odometer
    return [{ kind: 'odometer', field: 'odometer', unitId: unitIds[0]!, at: `${wo.openedOn}T18:00:00.000Z`, km, precision: 'day' }]
  },
}

export async function writeFindings(db: D1Database, recordTable: string, recordId: string, findings: Finding[]) {
  const placeholders = VERIFIER_RULES.map(() => '?').join(',')
  const stmts = [
    db.prepare(`DELETE FROM data_flags WHERE record_table = ? AND record_id = ? AND status = 'open' AND rule IN (${placeholders})`).bind(recordTable, recordId, ...VERIFIER_RULES),
    ...findings.map((f) =>
      db
        .prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(uuidv7(), recordTable, recordId, f.rule, f.severity, recordTable === 'work_orders' ? `${f.field}: ${f.detail}` : f.detail, JSON.stringify({ field: f.field, ...f.evidence })),
    ),
    changeStmt(db, 'flags', recordId),
  ]
  await db.batch(stmts)
}

export async function verifyRecord(db: D1Database, ev: EvidenceProvider, recordTable: string, recordId: string): Promise<Finding[]> {
  const build = claimBuilders[recordTable]
  if (!build) throw new Error(`No verifier for ${recordTable}`)
  const claims = await build(db, recordId)
  const findings = await verifyClaims(claims, ev)
  await writeFindings(db, recordTable, recordId, findings)
  return findings
}

/** Nightly: re-check recent records (Samsara reports settle over ~72 h). */
export async function verifyRecent(db: D1Database, ev: EvidenceProvider, sinceDay: string): Promise<number> {
  const { results } = await db
    .prepare(`SELECT id FROM work_orders WHERE odometer IS NOT NULL AND opened_on >= ? LIMIT 200`)
    .bind(sinceDay)
    .all<{ id: string }>()
  for (const r of results) await verifyRecord(db, ev, 'work_orders', r.id)
  return results.length
}
