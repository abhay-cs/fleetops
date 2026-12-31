// The numbers behind the dashboard: what needs attention, the KPI cards, books health, search and the vendor list.
// All read-only. The KPI cards count approved rows only; drafts and rows waiting for review are counted as "excluded".
// Vendor merge review and the fleet analytics charts are not built yet: the screens say so (src/routes/vendors.tsx, analytics.tsx).
import { Hono } from 'hono'
import { ruleLabel } from '../../shared/ruleLabels'
import { tripLabel } from '../../shared/tripModel'
import type { BooksHealth, SearchHit, Severity, UnitKind, Vendor } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { buildAttention } from '../dashboard/attention'
import { computeSpendMetrics, type PoRow, type Scope, spendWindow, type WoRow } from '../dashboard/spend'
import { computeTripMetrics } from '../dashboard/tripMetrics'
import { addDays, localDay } from '../lib/time'

export const dashboardRoutes = new Hono<AppEnv>()

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The global scope from the query string. Without a range: the last six calendar months including this one, like the app. */
export function scopeOf(q: Record<string, string>, now: number = Date.now()): Scope {
  const today = localDay(now)
  const [y, m] = today.split('-').map(Number) as [number, number]
  const from = ISO_DAY.test(q.from ?? '') ? q.from! : new Date(Date.UTC(y, m - 6, 1)).toISOString().slice(0, 10)
  const to = ISO_DAY.test(q.to ?? '') ? q.to! : addDays(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), -1)
  return { from, to, unit: q.unit || undefined, kind: q.kind === 'truck' || q.kind === 'trailer' ? q.kind : 'all' }
}

dashboardRoutes.get('/attention', async (c) => c.json(await buildAttention(c.env.DB, scopeOf(c.req.query()))))

// ------------------------------------------------------------------ KPI cards

dashboardRoutes.get('/metrics', async (c) => {
  const db = c.env.DB
  const scope = scopeOf(c.req.query())
  const win = spendWindow(scope)
  // Approved rows only inside the dates the cards read; everything not yet approved, to count what is left out.
  const [pos, wos, units] = await Promise.all([
    db
      .prepare(
        `SELECT po_date AS date, unit_id AS unitId, amount_cad_minor AS cadMinor, payment_status AS payment, review_status AS review
           FROM purchase_orders WHERE po_status = 'filled' AND (review_status <> 'approved' OR po_date BETWEEN ?1 AND ?2)`,
      )
      .bind(win.from, win.to)
      .all<PoRow>(),
    db
      .prepare(
        `SELECT w.opened_on AS date, w.amount_cad_minor AS cadMinor, w.review_status AS review,
                EXISTS (SELECT 1 FROM purchase_orders p WHERE p.work_order_id = w.id) AS hasPo,
                (SELECT json_group_array(unit_id) FROM (SELECT unit_id FROM work_order_units WHERE work_order_id = w.id ORDER BY unit_id)) AS unitIds
           FROM work_orders w WHERE w.rejected_at IS NULL AND (w.review_status <> 'approved' OR w.opened_on BETWEEN ?1 AND ?2)`,
      )
      .bind(win.from, win.to)
      .all<Omit<WoRow, 'hasPo' | 'unitIds'> & { hasPo: number; unitIds: string }>(),
    db.prepare(`SELECT id, kind, status FROM units`).all<{ id: string; kind: UnitKind; status: string }>(),
  ])
  const input = {
    pos: pos.results,
    wos: wos.results.map((w) => ({ ...w, hasPo: w.hasPo === 1, unitIds: JSON.parse(w.unitIds ?? '[]') as string[] })),
    kindOf: new Map(units.results.map((u) => [u.id, u.kind])),
    activeUnits: units.results.filter((u) => u.status === 'active'),
  }
  const cards = computeSpendMetrics(input, scope)
  // Earnings, margin and fuel per mile come from approved trip sheets; until one is approved the cards keep their "starts once" note.
  const fromTrips = new Map((await computeTripMetrics(db, input, scope))?.map((m) => [m.id, m]))
  return c.json(cards.map((m) => fromTrips.get(m.id) ?? m))
})

// ------------------------------------------------------------------ books health

const REVIEW_COUNTS = (table: string, where: string) =>
  `SELECT COALESCE(SUM(review_status = 'approved'), 0) AS approved, COALESCE(SUM(review_status = 'needs_review'), 0) AS needsReview, COALESCE(SUM(review_status = 'draft'), 0) AS draft FROM ${table} WHERE ${where}`

interface Counts {
  approved: number
  needsReview: number
  draft: number
}

dashboardRoutes.get('/books-health', async (c) => {
  const db = c.env.DB
  const [wo, po, fuel, flags, imports] = await Promise.all([
    db.prepare(REVIEW_COUNTS('work_orders', 'rejected_at IS NULL')).first<Counts>(),
    db.prepare(REVIEW_COUNTS('purchase_orders', `po_status = 'filled'`)).first<Counts>(),
    db.prepare(REVIEW_COUNTS('fuel_purchases', '1 = 1')).first<Counts>(),
    db
      .prepare(
        `SELECT f.rule, COUNT(*) AS open, MIN(CASE f.severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END) AS rank
           FROM data_flags f LEFT JOIN work_orders w ON f.record_table = 'work_orders' AND w.id = f.record_id
          WHERE f.status = 'open' AND (f.record_table <> 'work_orders' OR w.rejected_at IS NULL)
          GROUP BY f.rule ORDER BY open DESC, f.rule`,
      )
      .all<{ rule: string; open: number; rank: number }>(),
    db.prepare(`SELECT status, COUNT(*) AS count FROM import_rows GROUP BY status`).all<{ status: 'imported' | 'needs_review' | 'skipped'; count: number }>(),
  ])
  const zero: Counts = { approved: 0, needsReview: 0, draft: 0 }
  const w = wo ?? zero
  const p = po ?? zero
  const f = fuel ?? zero
  // Fuel purchases are saved straight from the weekly file with no approval step, so they stay out of the verified share.
  const total = w.approved + w.needsReview + w.draft + p.approved + p.needsReview + p.draft
  const severity: Severity[] = ['error', 'warning', 'info']
  const body: BooksHealth = {
    verifiedShare: total ? (w.approved + p.approved) / total : 1,
    openFlags: flags.results.reduce((n, r) => n + r.open, 0),
    byType: [
      { recordType: 'work_orders', label: 'Work orders', ...w },
      { recordType: 'purchase_orders', label: 'Purchase orders', ...p },
      { recordType: 'fuel_purchases', label: 'Fuel purchases', ...f, note: 'Saved straight from the weekly Petro-Pass file. There is nothing to approve; the trip sheet review checks them.' },
    ],
    flagsByRule: flags.results.map((r) => ({ rule: r.rule, label: ruleLabel(r.rule), severity: severity[r.rank]!, open: r.open })),
    importRows: (['imported', 'needs_review', 'skipped'] as const).map((status) => ({ status, count: imports.results.find((r) => r.status === status)?.count ?? 0 })),
  }
  return c.json(body)
})

// ------------------------------------------------------------------ search (the ⌘K palette)
// Ops records only. Customers, loads, ports and dispatch places live on GET /dispatch/search (Dispatch-scoped ⌘K).

/** Escape the characters LIKE treats as wildcards, so what is typed is matched as typed. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, '\\$&')

dashboardRoutes.get('/search', async (c) => {
  const db = c.env.DB
  // "Trip 7123" is how the number is shown; strip that so a typed trip number still hits the envelope.
  const q = (c.req.query('q') ?? '').trim().toLowerCase().replace(/^trip\s+/, '').slice(0, 60)
  if (!q) return c.json([] satisfies SearchHit[])
  const prefix = `${likeEscape(q)}%`
  const contains = `%${likeEscape(q)}%`
  // Words inside text need three letters or more; one or two characters only match the start of a number.
  const text = q.length >= 3
  // Plates are written with spaces and dashes; compare without.
  const plateKey = `${likeEscape(q.replace(/[\s-]/g, ''))}%`

  const [units, trips, drivers, vendors, pos, wos, mechanics, fuel, docs] = await Promise.all([
    db
      .prepare(
        `SELECT id, unit_number AS unitNumber, kind, unit_type AS unitType, make, plate, status FROM units
          WHERE lower(unit_number) LIKE ?1 ESCAPE '\\' OR REPLACE(REPLACE(lower(COALESCE(plate, '')), ' ', ''), '-', '') LIKE ?2 ESCAPE '\\'
          ORDER BY lower(unit_number) = ?3 DESC, status = 'active' DESC, unit_number LIMIT 5`,
      )
      .bind(prefix, plateKey, q)
      .all<{ id: string; unitNumber: string; kind: UnitKind; unitType: string | null; make: string | null; plate: string | null; status: string }>(),
    db
      .prepare(
        `SELECT t.id, t.start_date AS startDate, t.end_date AS endDate, t.raw_unit_text AS rawUnit, t.unit_id AS unitId, t.review_status AS review,
                u.unit_number AS unitNumber,
                (SELECT json_group_array(number) FROM (SELECT number FROM trip_numbers WHERE trip_id = t.id ORDER BY position)) AS numbers
           FROM trips t
           LEFT JOIN units u ON u.id = t.unit_id
          WHERE EXISTS (SELECT 1 FROM trip_numbers n WHERE n.trip_id = t.id AND lower(n.number) LIKE ?1 ESCAPE '\\')
             OR lower(t.raw_unit_text) LIKE ?1 ESCAPE '\\'
             OR (u.unit_number IS NOT NULL AND lower(u.unit_number) LIKE ?1 ESCAPE '\\')
          ORDER BY EXISTS (SELECT 1 FROM trip_numbers n WHERE n.trip_id = t.id AND lower(n.number) = ?2) DESC, t.end_date DESC
          LIMIT 4`,
      )
      .bind(prefix, q)
      .all<{ id: string; startDate: string; endDate: string; rawUnit: string; unitId: string | null; review: string; unitNumber: string | null; numbers: string | null }>(),
    db
      .prepare(
        `SELECT d.id, d.name, d.status FROM drivers d
          WHERE lower(d.name) LIKE ?1 ESCAPE '\\' OR (?3 AND lower(d.name) LIKE ?2 ESCAPE '\\')
             OR EXISTS (SELECT 1 FROM driver_aliases a WHERE a.driver_id = d.id AND a.alias LIKE ?1 ESCAPE '\\')
          ORDER BY lower(d.name) = ?4 DESC, d.status = 'active' DESC, d.name LIMIT 4`,
      )
      .bind(prefix, contains, text ? 1 : 0, q)
      .all<{ id: string; name: string; status: string }>(),
    db
      .prepare(
        `SELECT v.id, v.canonical_name AS name, v.category FROM vendors v
          WHERE (?3 AND lower(v.canonical_name) LIKE ?2 ESCAPE '\\') OR lower(v.canonical_name) LIKE ?1 ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM vendor_aliases a WHERE a.vendor_id = v.id AND a.alias LIKE ?1 ESCAPE '\\')
          ORDER BY lower(v.canonical_name) = ?4 DESC, lower(v.canonical_name) LIKE ?1 ESCAPE '\\' DESC, v.canonical_name LIMIT 3`,
      )
      .bind(prefix, contains, text ? 1 : 0, q)
      .all<{ id: string; name: string; category: string | null }>(),
    db
      .prepare(
        `SELECT id, po_number AS poNumber, ledger, po_date AS date, description FROM purchase_orders
          WHERE po_status = 'filled' AND (lower(COALESCE(po_number, '')) LIKE ?1 ESCAPE '\\' OR lower(COALESCE(invoice_number, '')) LIKE ?1 ESCAPE '\\')
          ORDER BY po_number = ?2 DESC, po_date DESC LIMIT 4`,
      )
      .bind(prefix, q)
      .all<{ id: string; poNumber: string | null; ledger: string; date: string | null; description: string | null }>(),
    db
      .prepare(
        `SELECT w.id, w.raw_unit_text AS rawUnit, w.opened_on AS date, w.repairs_text AS repairs,
                (SELECT group_concat(u.unit_number, ', ') FROM work_order_units x JOIN units u ON u.id = x.unit_id WHERE x.work_order_id = w.id) AS units
           FROM work_orders w
          WHERE w.rejected_at IS NULL AND (lower(COALESCE(w.legacy_number, '')) = ?1 OR lower(COALESCE(w.invoice_number, '')) LIKE ?2 ESCAPE '\\' OR (?4 AND lower(COALESCE(w.repairs_text, '')) LIKE ?3 ESCAPE '\\'))
          ORDER BY w.opened_on DESC LIMIT 4`,
      )
      .bind(q, prefix, contains, text ? 1 : 0)
      .all<{ id: string; rawUnit: string | null; date: string | null; repairs: string | null; units: string | null }>(),
    db
      .prepare(
        `SELECT id, name, status FROM mechanics
          WHERE lower(name) LIKE ?1 ESCAPE '\\' OR (?3 AND lower(name) LIKE ?2 ESCAPE '\\')
          ORDER BY lower(name) = ?4 DESC, status = 'active' DESC, name LIMIT 3`,
      )
      .bind(prefix, contains, text ? 1 : 0, q)
      .all<{ id: string; name: string; status: string }>(),
    db
      .prepare(
        `SELECT p.id, p.local_date AS date, p.station, p.city, p.region, p.kind, p.card, u.unit_number AS unitNumber
           FROM fuel_purchases p
           LEFT JOIN units u ON u.id = p.unit_id
          WHERE ?3 AND (lower(p.card) LIKE ?1 ESCAPE '\\' OR lower(p.station) LIKE ?2 ESCAPE '\\' OR lower(p.city) LIKE ?2 ESCAPE '\\')
          ORDER BY p.purchased_at DESC LIMIT 3`,
      )
      .bind(prefix, contains, text ? 1 : 0)
      .all<{ id: string; date: string; station: string; city: string; region: string; kind: string; card: string; unitNumber: string | null }>(),
    db
      .prepare(
        `SELECT id, doc_type AS docType, original_filename AS filename, status, created_at AS at FROM documents
          WHERE id = ?1 OR (?3 AND lower(COALESCE(original_filename, '')) LIKE ?2 ESCAPE '\\')
          ORDER BY created_at DESC LIMIT 4`,
      )
      .bind(q, contains, text ? 1 : 0)
      .all<{ id: string; docType: string; filename: string | null; status: string; at: string }>(),
  ])

  const hits: SearchHit[] = []
  for (const u of units.results)
    hits.push({ type: 'unit', id: u.id, label: `Unit ${u.unitNumber}`, sub: [u.unitType ?? u.kind, u.make, u.plate, u.status === 'active' ? null : 'retired'].filter(Boolean).join(' · '), to: '/units/$unitId', params: { unitId: u.id } })
  for (const t of trips.results) {
    const numbers = (JSON.parse(t.numbers ?? '[]') as unknown[]).filter((n): n is string => typeof n === 'string')
    hits.push({
      type: 'trip',
      id: t.id,
      label: tripLabel({ tripNumbers: numbers, rawUnitText: t.rawUnit, unitId: t.unitId }, t.unitNumber ?? undefined),
      sub: [t.startDate && t.endDate ? `${t.startDate} → ${t.endDate}` : null, t.review === 'approved' ? null : t.review.replace(/_/g, ' ')].filter(Boolean).join(' · '),
      to: '/trips',
      search: { focus: t.id, open: t.id },
    })
  }
  for (const d of drivers.results)
    hits.push({ type: 'driver', id: d.id, label: d.name, sub: d.status === 'active' ? 'Driver' : 'Driver · inactive', to: '/drivers', search: { focus: d.id } })
  for (const v of vendors.results) hits.push({ type: 'vendor', id: v.id, label: v.name, sub: `Vendor${v.category ? ` · ${v.category}` : ''}`, to: '/vendors' })
  for (const p of pos.results)
    hits.push({
      type: 'purchase_order',
      id: p.id,
      label: p.ledger === 'extras' ? `Extras #${p.poNumber ?? '(none)'}` : `PO ${p.poNumber ?? '(none)'}`,
      sub: [p.date, p.description].filter(Boolean).join(' · '),
      to: '/purchase-orders',
      search: { ...(p.ledger === 'extras' ? { ledger: 'extras' } : {}), focus: p.id },
    })
  for (const w of wos.results)
    hits.push({ type: 'work_order', id: w.id, label: ['Work order', w.units ?? w.rawUnit].filter(Boolean).join(' · '), sub: [w.date, w.repairs].filter(Boolean).join(' · '), to: '/work-orders', search: { focus: w.id } })
  for (const m of mechanics.results)
    hits.push({ type: 'mechanic', id: m.id, label: m.name, sub: m.status === 'active' ? 'Mechanic' : 'Mechanic · inactive', to: '/mechanics', search: { focus: m.id } })
  for (const p of fuel.results) {
    const kind = p.kind === 'def' ? 'DEF' : p.kind.charAt(0).toUpperCase() + p.kind.slice(1)
    hits.push({
      type: 'fuel_purchase',
      id: p.id,
      label: [kind, p.station].filter(Boolean).join(' · '),
      sub: [p.date, [p.city, p.region].filter(Boolean).join(', '), p.unitNumber ? `Unit ${p.unitNumber}` : `card ${p.card}`].filter(Boolean).join(' · '),
      to: '/fuel',
      search: { q, focus: p.id },
    })
  }
  for (const d of docs.results)
    hits.push({ type: 'document', id: d.id, label: d.filename ?? `Photo ${d.id.slice(-5)}`, sub: [d.docType.replace(/_/g, ' '), d.at.slice(0, 10), d.status.replace(/_/g, ' ')].join(' · '), to: '/review/$documentId', params: { documentId: d.id } })
  return c.json(hits)
})

// ------------------------------------------------------------------ vendors (the list; merge review comes later)

dashboardRoutes.get('/vendors', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT v.id, v.canonical_name AS canonicalName, v.category,
            (SELECT json_group_array(a.alias) FROM vendor_aliases a WHERE a.vendor_id = v.id) AS aliases,
            COALESCE(s.n, 0) AS poCount, COALESCE(s.cad, 0) AS spendCadMinor
       FROM vendors v
       LEFT JOIN (SELECT vendor_id, COUNT(*) AS n, SUM(COALESCE(amount_cad_minor, 0)) AS cad FROM purchase_orders
                   WHERE review_status = 'approved' AND po_status = 'filled' AND vendor_id IS NOT NULL GROUP BY vendor_id) s ON s.vendor_id = v.id
      WHERE v.is_active = 1
      ORDER BY spendCadMinor DESC, v.canonical_name`,
  ).all<Omit<Vendor, 'aliases'> & { aliases: string }>()
  return c.json(results.map((v): Vendor => ({ ...v, aliases: (JSON.parse(v.aliases ?? '[]') as string[]).sort() })))
})
