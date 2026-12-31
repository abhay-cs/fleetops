// "Needs attention": what the office should look at next, worked out from the database. Ranked errors first, then the
// biggest piles. Each item links to where it can be fixed.
import { tieOutItems } from '../trips/tieOut'
import { formatMinor } from '../../shared/format'
import { ruleLabel } from '../../shared/ruleLabels'
import type { AttentionItem, Severity } from '../../shared/types'
import { scanLimit, scansUsed } from '../extraction/run'
import { addDays, localDay } from '../lib/time'
import type { Scope } from './spend'

/** Individual error items shown before the rest are rolled into one line. */
const MAX_ERROR_ITEMS = 25
/** A weekly Petro-Pass file is overdue after this many days. */
export const FUEL_STALE_DAYS = 8

const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 }

const NOUNS: Record<string, [string, string]> = {
  work_orders: ['work order', 'work orders'],
  purchase_orders: ['purchase order', 'purchase orders'],
  units: ['unit', 'units'],
  drivers: ['driver', 'drivers'],
  fuel_purchases: ['fuel purchase', 'fuel purchases'],
  fuel_uploads: ['fuel file', 'fuel files'],
  documents: ['photo', 'photos'],
  trips: ['trip sheet', 'trip sheets'],
}
const noun = (table: string, n: number) => (NOUNS[table] ?? ['record', 'records'])[n === 1 ? 0 : 1]

/** Where the list for a kind of record lives, for a pile of flags on it. */
function listFor(table: string): Pick<AttentionItem, 'to' | 'search'> {
  switch (table) {
    case 'work_orders':
      return { to: '/work-orders', search: { status: 'needs_review' } }
    case 'purchase_orders':
      return { to: '/purchase-orders', search: { status: 'needs_review' } }
    case 'units':
      return { to: '/units' }
    case 'drivers':
      return { to: '/drivers' }
    case 'fuel_purchases':
    case 'fuel_uploads':
      return { to: '/fuel', search: { check: 'issues' } }
    case 'documents':
      return { to: '/review' }
    case 'trips':
      return { to: '/trips' }
    default:
      return { to: '/books-health' }
  }
}

/** One line of help under a pile of flags. Rules without a line get the generic one. */
const HELP: Record<string, string> = {
  unknown_vendor: 'Map each name to a vendor or add a new one.',
  currency_assumed: 'No currency was written. Confirm CAD, or set USD.',
  amount_missing: 'Add the amount so it counts in the numbers.',
  fx_missing: 'The exchange rate for that day is not in yet. It fills in after the next Bank of Canada sync.',
  date_missing: 'Add the date so the row lands in the right month.',
  possible_duplicate: 'Check whether the same paper was entered twice.',
}
const GENERIC_HELP = 'Open the list and check each flagged row.'

/** Unit problems are reported from the rows themselves (below), not once more as flags. */
const UNIT_RULES = new Set(['unit_unresolved', 'unit_missing', 'unit_unclear', 'unit_multiple', 'multi_unit_ambiguous'])

interface ErrorFlagRow {
  id: string
  tbl: string
  rid: string
  rule: string
  detail: string | null
  woDoc: string | null
  woUnits: string | null
  woDate: string | null
  poDoc: string | null
  poNumber: string | null
  ledger: string | null
  unitNumber: string | null
  fuelCity: string | null
  fuelDate: string | null
}

function errorLabel(r: ErrorFlagRow): string {
  switch (r.tbl) {
    case 'work_orders':
      return ['Work order', r.woUnits, r.woDate].filter(Boolean).join(' · ')
    case 'purchase_orders':
      return `${r.ledger === 'extras' ? 'Extras #' : 'PO '}${r.poNumber ?? '(no number)'}`
    case 'units':
      return `Unit ${r.unitNumber ?? r.rid}`
    case 'fuel_purchases':
      return ['Fuel purchase', r.fuelCity, r.fuelDate].filter(Boolean).join(' · ')
    case 'documents':
      return `Photo ${r.rid.slice(-5)}`
    default:
      return (NOUNS[r.tbl]?.[0] ?? r.tbl).replace(/^./, (c) => c.toUpperCase())
  }
}

function errorTarget(r: ErrorFlagRow): Pick<AttentionItem, 'to' | 'params' | 'search'> {
  const documentId = r.woDoc ?? r.poDoc ?? (r.tbl === 'documents' ? r.rid : null)
  if (documentId) return { to: '/review/$documentId', params: { documentId } }
  switch (r.tbl) {
    case 'work_orders':
      return { to: '/work-orders', search: { focus: r.rid } }
    case 'purchase_orders':
      return { to: '/purchase-orders', search: { focus: r.rid } }
    case 'units':
      return { to: '/units/$unitId', params: { unitId: r.rid } }
    default:
      return listFor(r.tbl)
  }
}

export async function buildAttention(db: D1Database, scope: Scope, now: number = Date.now()): Promise<AttentionItem[]> {
  const items: AttentionItem[] = []
  const today = localDay(now)

  const [queue, failed, errors, errorTotal, groups, noUnitWo, noUnitPo, fuelNoUnit, lastUpload, pendingVehicles, safety, oldDue] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM documents WHERE status = 'needs_review'`).first<{ n: number; oldest: string | null }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM documents WHERE status = 'failed'`).first<{ n: number }>(),
    db
      .prepare(
        `SELECT f.id, f.record_table AS tbl, f.record_id AS rid, f.rule, f.detail,
                w.document_id AS woDoc, COALESCE((SELECT group_concat(u2.unit_number, ', ') FROM work_order_units x JOIN units u2 ON u2.id = x.unit_id WHERE x.work_order_id = w.id), w.raw_unit_text) AS woUnits, w.opened_on AS woDate,
                p.document_id AS poDoc, p.po_number AS poNumber, p.ledger, u.unit_number AS unitNumber, fp.city AS fuelCity, fp.local_date AS fuelDate
           FROM data_flags f
           LEFT JOIN work_orders w ON f.record_table = 'work_orders' AND w.id = f.record_id
           LEFT JOIN purchase_orders p ON f.record_table = 'purchase_orders' AND p.id = f.record_id
           LEFT JOIN units u ON f.record_table = 'units' AND u.id = f.record_id
           LEFT JOIN fuel_purchases fp ON f.record_table = 'fuel_purchases' AND fp.id = f.record_id
          WHERE f.status = 'open' AND f.severity = 'error' AND (f.record_table <> 'work_orders' OR w.rejected_at IS NULL)
          ORDER BY f.created_at DESC LIMIT ?`,
      )
      .bind(MAX_ERROR_ITEMS)
      .all<ErrorFlagRow>(),
    db
      .prepare(`SELECT COUNT(*) AS n FROM data_flags f LEFT JOIN work_orders w ON f.record_table = 'work_orders' AND w.id = f.record_id WHERE f.status = 'open' AND f.severity = 'error' AND (f.record_table <> 'work_orders' OR w.rejected_at IS NULL)`)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT f.record_table AS tbl, f.rule, MIN(CASE f.severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END) AS rank, COUNT(*) AS n
           FROM data_flags f LEFT JOIN work_orders w ON f.record_table = 'work_orders' AND w.id = f.record_id
          WHERE f.status = 'open' AND f.severity <> 'error' AND (f.record_table <> 'work_orders' OR w.rejected_at IS NULL)
          GROUP BY f.record_table, f.rule`,
      )
      .all<{ tbl: string; rule: string; rank: number; n: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS n FROM work_orders w WHERE w.rejected_at IS NULL AND w.review_status <> 'approved' AND NOT EXISTS (SELECT 1 FROM work_order_units x WHERE x.work_order_id = w.id)`)
      .first<{ n: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS n FROM purchase_orders WHERE po_status = 'filled' AND charge_target = 'unit' AND unit_id IS NULL AND review_status <> 'approved'`)
      .first<{ n: number }>(),
    db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT card) AS cards FROM fuel_purchases WHERE unit_id IS NULL`).first<{ n: number; cards: number }>(),
    db.prepare(`SELECT created_at AS at FROM fuel_uploads WHERE status = 'applied' ORDER BY created_at DESC LIMIT 1`).first<{ at: string }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM samsara_vehicle_matches WHERE status = 'pending'`).first<{ n: number }>(),
    db
      .prepare(
        `SELECT u.id, u.unit_number AS unitNumber, MAX(w.safety_due) AS due
           FROM work_orders w JOIN work_order_units x ON x.work_order_id = w.id JOIN units u ON u.id = x.unit_id
          WHERE w.rejected_at IS NULL AND w.safety_due GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND u.status = 'active'
            AND (?1 IS NULL OR u.id = ?1) AND (?2 = 'all' OR u.kind = ?2)
          GROUP BY u.id HAVING due <= ?3 ORDER BY due, u.unit_number`,
      )
      .bind(scope.unit ?? null, scope.kind, addDays(today, 30))
      .all<{ id: string; unitNumber: string; due: string }>(),
    db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cad_minor), 0) AS cad FROM purchase_orders WHERE po_status = 'filled' AND payment_status = 'due' AND po_date < ?`)
      .bind(addDays(today, -30))
      .first<{ n: number; cad: number }>(),
  ])

  // Photos
  if (queue?.n)
    items.push({ id: 'queue', rule: 'review_queue', severity: 'warning', title: `${queue.n} ${noun('documents', queue.n)} waiting for review`, detail: `Oldest from ${queue.oldest?.slice(0, 10) ?? 'today'}`, to: '/review', count: queue.n })
  if (failed?.n)
    items.push({ id: 'failed_documents', rule: 'extraction_failed', severity: 'error', title: `${failed.n} ${noun('documents', failed.n)} could not be read`, detail: 'Open the review queue to retry, or type the record in by hand.', to: '/review', count: failed.n })

  // Errors, one line each
  for (const r of errors.results)
    items.push({ id: r.id, rule: r.rule, severity: 'error', title: `${errorLabel(r)}: ${ruleLabel(r.rule)}`, detail: r.detail ?? '', ...errorTarget(r) })
  if ((errorTotal?.n ?? 0) > errors.results.length) {
    const more = errorTotal!.n - errors.results.length
    items.push({ id: 'errors_more', rule: 'error_flags', severity: 'error', title: `${more} more error flags`, detail: 'Open Books health to see every open flag by rule.', to: '/books-health', count: more })
  }

  // Warnings and info, one line per kind of record and rule
  for (const g of groups.results) {
    if (UNIT_RULES.has(g.rule) && (g.tbl === 'work_orders' || g.tbl === 'purchase_orders')) continue
    items.push({
      id: `${g.tbl}:${g.rule}`,
      rule: g.rule,
      severity: g.rank === 1 ? 'warning' : 'info',
      title: `${g.n} ${noun(g.tbl, g.n)}: ${ruleLabel(g.rule)}`,
      detail: HELP[g.rule] ?? GENERIC_HELP,
      ...listFor(g.tbl),
      count: g.n,
    })
  }

  // Units that were not resolved (looked at from the rows, so the line goes away as soon as the unit is picked)
  if (noUnitWo?.n)
    items.push({
      id: 'work_orders:no_unit',
      rule: 'unit_unresolved',
      severity: 'warning',
      title: `${noUnitWo.n} ${noun('work_orders', noUnitWo.n)} with no unit picked`,
      detail: 'A unit number that is not on the list, or several in one cell. Pick the unit on each row; the app never splits them on its own.',
      to: '/work-orders',
      search: { status: 'needs_review' },
      count: noUnitWo.n,
    })
  if (noUnitPo?.n)
    items.push({
      id: 'purchase_orders:no_unit',
      rule: 'unit_unresolved',
      severity: 'warning',
      title: `${noUnitPo.n} ${noun('purchase_orders', noUnitPo.n)} charged to a unit, but no unit picked`,
      detail: 'Pick the unit on each row so the cost lands on the right truck or trailer.',
      to: '/purchase-orders',
      search: { status: 'needs_review' },
      count: noUnitPo.n,
    })

  // Fuel
  if (fuelNoUnit?.n)
    items.push({
      id: 'fuel_no_unit',
      rule: 'fuel_no_unit',
      severity: 'warning',
      title: `${fuelNoUnit.n} fuel ${fuelNoUnit.n === 1 ? 'purchase has' : 'purchases have'} no truck`,
      detail: `${fuelNoUnit.cards} fuel ${fuelNoUnit.cards === 1 ? 'card is' : 'cards are'} not in the card list yet. Add the truck for each card and the purchases fill in.`,
      to: '/fuel',
      search: { view: 'cards' },
      count: fuelNoUnit.n,
    })
  if (lastUpload) {
    const age = now - Date.parse(lastUpload.at)
    if (age > FUEL_STALE_DAYS * 86_400_000)
      items.push({ id: 'fuel_stale', rule: 'fuel_sync_stale', severity: 'warning', title: `Petro-Pass file is ${Math.floor(age / 86_400_000)} days old`, detail: `The last weekly file was uploaded on ${lastUpload.at.slice(0, 10)}. Upload this week's file on the Fuel page.`, to: '/fuel' })
  } else {
    items.push({ id: 'fuel_stale', rule: 'fuel_sync_stale', severity: 'info', title: 'No Petro-Pass file uploaded yet', detail: 'Upload the weekly file on the Fuel page so fuel can be matched to trips.', to: '/fuel' })
  }

  // Trip envelopes against dispatch: loads to link, trip numbers never dispatched, dispatches with no envelope
  items.push(...(await tieOutItems(db, today)))

  // Samsara
  if (pendingVehicles?.n)
    items.push({ id: 'samsara_matches', rule: 'samsara_unmatched', severity: 'info', title: `${pendingVehicles.n} Samsara ${pendingVehicles.n === 1 ? 'vehicle' : 'vehicles'} not linked to a unit`, detail: 'Link them in Settings so their data counts.', to: '/settings', count: pendingVehicles.n })

  // Safety inspections (the latest "safety due" date written on each unit's work orders)
  const overdue = safety.results.filter((u) => u.due < today)
  const soon = safety.results.filter((u) => u.due >= today)
  const list = (us: typeof overdue) => `${us.slice(0, 4).map((u) => `${u.unitNumber} (${u.due})`).join(', ')}${us.length > 4 ? ' …' : ''}`
  if (overdue.length)
    items.push({ id: 'safety_overdue', rule: 'safety_due', severity: 'error', title: `${overdue.length} ${noun('units', overdue.length)} past the safety due date`, detail: `${list(overdue)}. From the latest work order that has a safety date.`, to: '/units', count: overdue.length })
  if (soon.length)
    items.push({ id: 'safety_soon', rule: 'safety_due', severity: 'warning', title: `${soon.length} ${noun('units', soon.length)} with safety due in the next 30 days`, detail: `${list(soon)}.`, to: '/units', count: soon.length })

  // Money
  if (oldDue?.n)
    items.push({ id: 'po_due', rule: 'po_overdue', severity: 'warning', title: `${oldDue.n} ${noun('purchase_orders', oldDue.n)} unpaid for 30+ days`, detail: `${formatMinor(oldDue.cad)} CAD outstanding`, to: '/purchase-orders', search: { payment: 'due' }, count: oldDue.n })

  // Scan limits
  for (const [docType, label] of [['trip_sheet', 'trip sheet'], ['work_order', 'work order']] as const) {
    const [used, limit] = await Promise.all([scansUsed(db, docType), scanLimit(db, docType)])
    if (!limit || used < limit * 0.8) continue
    const resetsOn = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
    items.push({
      id: `scans_${docType}`,
      rule: 'scan_limit',
      severity: used >= limit ? 'error' : 'warning',
      title: used >= limit ? `Monthly ${label} scans used up (${used} of ${limit})` : `${limit - used} ${label} scans left this month`,
      detail: used >= limit ? `New photos are kept but not read until ${resetsOn}.` : `${used} of ${limit} used. The count resets on ${resetsOn}.`,
      to: '/settings',
    })
  }

  return items.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.count ?? 1) - (a.count ?? 1))
}
