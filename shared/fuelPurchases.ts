// Petro-Pass purchase files: the weekly "Purchases Based on Statement Period" file and the "Purchase Details by Card"
// report the office downloads for any dates. One row = one purchase: one fill-up of one product on one fuel card. The files
// name the card but never the truck. Both layouts come out as the same purchases, with the same duplicate key.
// Pure and shared: the Worker feeds it rows from an xlsx, a CSV or a PDF; tests feed it made-up rows.

export type PurchaseKind = 'diesel' | 'def' | 'gasoline' | 'other'
export type Cell = string | number | null | undefined

export interface ParsedPurchase {
  /** 1-based row in the sheet. */
  rowNumber: number
  /** As printed ("0017"): leading zeros kept. */
  card: string
  localDate: string
  localTime: string | null
  /** UTC. The file's time is read as local to the station's province or state. */
  purchasedAt: string
  /** True when the region had no known time zone (read as UTC) or the time was missing (read as noon). */
  timeAssumed: boolean
  station: string
  city: string
  region: string
  country: 'CA' | 'US'
  productRaw: string
  kind: PurchaseKind
  litres: number
  grossMinor: number
  discountMinor: number
  /** The amount charged: gross minus discount. The card report prints only this. */
  netMinor: number
  /** Tax already inside the amount. */
  gstMinor: number
  pstMinor: number
  odometerRaw: string | null
  miscRaw: string | null
  driverRaw: string | null
  dedupeKey: string
  /** The row as written, by header, for import_rows. */
  raw: Record<string, string | number | null>
}

export interface ParsedPurchaseFile {
  account: string | null
  /** The statement date printed in the title ("14-Oct-2026"), ISO. */
  statementDate: string | null
  purchases: ParsedPurchase[]
  /** Lines that are not fuel (a grocery purchase), not saved: "GROCY $6.34 on card 0013, 2026-10-05". */
  notFuel: string[]
  periodFrom: string | null
  periodTo: string | null
  /** The file's own totals row, when it has one. */
  totals: { litres: number | null; grossMinor: number | null; netMinor: number | null } | null
  /** Things worth a person's eye: rows skipped, totals that disagree. */
  problems: string[]
}

export type ParsePurchasesResult = { ok: true; file: ParsedPurchaseFile } | { ok: false; error: string }

const CA_REGIONS = new Set(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'])

/** Station province or state → IANA time zone. Border towns can differ (Kenora is Central); this is the common case. */
const REGION_TZ: Record<string, string> = {
  BC: 'America/Vancouver', AB: 'America/Edmonton', SK: 'America/Regina', MB: 'America/Winnipeg', ON: 'America/Toronto', QC: 'America/Toronto',
  NB: 'America/Halifax', NS: 'America/Halifax', PE: 'America/Halifax', NL: 'America/St_Johns', YT: 'America/Whitehorse', NT: 'America/Yellowknife', NU: 'America/Iqaluit',
  WA: 'America/Los_Angeles', OR: 'America/Los_Angeles', CA: 'America/Los_Angeles', NV: 'America/Los_Angeles',
  ID: 'America/Denver', MT: 'America/Denver', WY: 'America/Denver', UT: 'America/Denver', CO: 'America/Denver', NM: 'America/Denver', AZ: 'America/Phoenix',
  ND: 'America/Chicago', SD: 'America/Chicago', NE: 'America/Chicago', KS: 'America/Chicago', OK: 'America/Chicago', TX: 'America/Chicago', MN: 'America/Chicago',
  IA: 'America/Chicago', MO: 'America/Chicago', AR: 'America/Chicago', LA: 'America/Chicago', WI: 'America/Chicago', IL: 'America/Chicago', MS: 'America/Chicago', AL: 'America/Chicago', TN: 'America/Chicago',
  MI: 'America/Detroit', IN: 'America/Indiana/Indianapolis', OH: 'America/New_York', KY: 'America/New_York', WV: 'America/New_York', PA: 'America/New_York', NY: 'America/New_York',
  NJ: 'America/New_York', VA: 'America/New_York', NC: 'America/New_York', SC: 'America/New_York', GA: 'America/New_York', FL: 'America/New_York', MD: 'America/New_York',
  DE: 'America/New_York', CT: 'America/New_York', MA: 'America/New_York', RI: 'America/New_York', VT: 'America/New_York', NH: 'America/New_York', ME: 'America/New_York',
}

export const regionCountry = (region: string): 'CA' | 'US' => (CA_REGIONS.has(region.toUpperCase()) ? 'CA' : 'US')

function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  )
  return Math.round((Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!) - utcMs) / 60_000)
}

/** A wall-clock date and time in a time zone → UTC ISO. Handles daylight saving on either side of the change. */
export function localToUtc(date: string, time: string | null, timeZone: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const [hh, mm] = (time ?? '12:00').split(':').map(Number) as [number, number]
  const guess = Date.UTC(y, m - 1, d, hh, mm)
  const first = guess - offsetMinutes(guess, timeZone) * 60_000
  return new Date(guess - offsetMinutes(first, timeZone) * 60_000).toISOString()
}

const norm = (v: Cell) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
const text = (v: Cell): string => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())

/** "1,234.50", "$12", 12.5 → 12.5. Null when it is not a plain number. */
function num(v: Cell): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = text(v).replace(/[$,\s]/g, '')
  if (!/^-?\d*\.?\d+$/.test(s)) return null
  return Number(s)
}

const toMinor = (v: Cell): number => Math.round((num(v) ?? 0) * 100)

function isoDay(v: Cell): string | null {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86_400_000)).toISOString().slice(0, 10) // Excel serial
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text(v))
  if (!m) return null
  return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`
}

function hhmm(v: Cell): string | null {
  if (typeof v === 'number' && v >= 0 && v < 1) {
    const mins = Math.round(v * 1440)
    return `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`
  }
  const m = /^(\d{1,2}):(\d{2})/.exec(text(v))
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null
}

/** Product as printed → kind. Weekly file: "DIESEL", "REGULAR GASOLINE"; card report: "DSL-LS", "REG GAS". */
export function kindOf(product: string): PurchaseKind {
  const p = product.toUpperCase()
  if (/\bDEF\b|EXHAUST FLUID/.test(p)) return 'def'
  if (/DIESEL|\bDSL|ULSD/.test(p)) return 'diesel'
  if (/GASOLINE|UNLEADED|PREMIUM|\bGAS\b|\bREG\b/.test(p)) return 'gasoline'
  return 'other'
}

const GALLON_L = 3.785411784
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** One row as read, before the time zone, kind and key are worked out. Both layouts produce these. */
type RowFields = Omit<ParsedPurchase, 'purchasedAt' | 'timeAssumed' | 'country' | 'kind' | 'dedupeKey'>

/**
 * The duplicate key uses only what every layout prints the same way: card, the station-local time, the kind of fuel and
 * the litres. Station text and product spelling differ between the weekly file and the card report, so they are left out;
 * the same purchase in both files gets the same key. `nth` keeps two identical fills in one file apart.
 */
export const dedupeBase = (p: { card: string; purchasedAt: string; kind: PurchaseKind; litres: number }) => [p.card, p.purchasedAt, p.kind, p.litres.toFixed(3)].join('|').toLowerCase()

/** Rows → purchases. Only fuel is kept; anything else (a grocery line) is listed in `notFuel` and not saved. */
function finish(rows: RowFields[], meta: Pick<ParsedPurchaseFile, 'account' | 'statementDate' | 'totals' | 'problems'> & { period?: [string, string] | null }): ParsePurchasesResult {
  const seen = new Map<string, number>()
  const purchases: ParsedPurchase[] = []
  const notFuel: string[] = []
  for (const f of rows) {
    const kind = kindOf(f.productRaw)
    if (kind === 'other') {
      notFuel.push(`${f.productRaw || 'No product'} $${(f.netMinor / 100).toFixed(2)} on card ${f.card}, ${f.localDate}`)
      continue
    }
    const tz = REGION_TZ[f.region]
    const purchasedAt = tz ? localToUtc(f.localDate, f.localTime, tz) : new Date(`${f.localDate}T${f.localTime ?? '12:00'}:00Z`).toISOString()
    const base = dedupeBase({ card: f.card, purchasedAt, kind, litres: f.litres })
    const nth = (seen.get(base) ?? 0) + 1
    seen.set(base, nth)
    purchases.push({ ...f, purchasedAt, timeAssumed: !tz || !f.localTime, country: f.region ? regionCountry(f.region) : 'CA', kind, dedupeKey: `${base}|${nth}` })
  }
  const days = purchases.map((p) => p.localDate).sort()
  const [periodFrom, periodTo] = meta.period ?? [days[0] ?? null, days[days.length - 1] ?? null]
  return { ok: true, file: { account: meta.account, statementDate: meta.statementDate, purchases, notFuel, periodFrom, periodTo, totals: meta.totals, problems: meta.problems } }
}

const rawOf = (header: Cell[], r: Cell[]) =>
  Object.fromEntries(header.flatMap((h, k) => (text(h) ? [[text(h), typeof r[k] === 'number' ? (r[k] as number) : text(r[k]) || null] as const] : [])))

/** Every file the Fuel page takes: the weekly statement file, or the "Purchase Details by Card" report (xlsx, CSV or PDF rows). */
export function parsePurchaseRows(rows: Cell[][]): ParsePurchasesResult {
  // Require a real Card # column — the Selection line also says "Card" and "Product Category".
  const headerAt = rows.findIndex(
    (r) => r.some((c) => /^card\s*#/.test(norm(c))) && r.some((c) => norm(c) === 'product' || /^product\b/.test(norm(c))),
  )
  if (headerAt < 0) return { ok: false, error: 'This does not look like a Petro-Pass purchases file: no row with Card # and Product headings.' }
  if (rows[headerAt]!.some((c) => norm(c) === 'purchase date')) return parseCardReport(rows, headerAt)
  const header = rows[headerAt]!.map(norm)
  const col = (match: (h: string) => boolean) => header.findIndex(match)
  const c = {
    card: col((h) => h.startsWith('card')),
    date: col((h) => h === 'date'),
    time: col((h) => h === 'time'),
    station: col((h) => h === 'location'),
    city: col((h) => h === 'city'),
    region: col((h) => h === 'prov' || h === 'province' || h === 'state'),
    product: col((h) => h.startsWith('product')),
    qty: col((h) => h.startsWith('quantity')),
    gross: col((h) => h.startsWith('gross')),
    discount: col((h) => h === 'discount'),
    net: col((h) => h.startsWith('net')),
    gst: col((h) => h.startsWith('gst')),
    pst: col((h) => h === 'pst'),
    odometer: col((h) => h === 'odometer'),
    misc: col((h) => h === 'misc'),
    driver1: col((h) => h === 'driver name 1'),
    driver2: col((h) => h === 'driver name 2'),
  }
  const missing = (['card', 'date', 'station', 'city', 'region', 'product', 'qty', 'gross'] as const).filter((k) => c[k] < 0)
  if (missing.length) return { ok: false, error: `Columns not found in the file: ${missing.join(', ')}.` }

  const cell = (r: Cell[], i: number): Cell => (i >= 0 ? r[i] : null)
  const optional = (r: Cell[], i: number) => text(cell(r, i)) || null

  // Account and statement date from the title block above the header.
  let account: string | null = null
  let statementDate: string | null = null
  for (const r of rows.slice(0, headerAt)) {
    for (const v of r) {
      const s = text(v)
      account ??= /Account:\s*(\d+)/i.exec(s)?.[1] ?? null
      const sd = /Statement Period\s+(\d{1,2})-([A-Za-z]{3})-(\d{4})/i.exec(s)
      if (sd && !statementDate) {
        const mi = MONTHS.indexOf(sd[2]!.toLowerCase())
        if (mi >= 0) statementDate = `${sd[3]}-${String(mi + 1).padStart(2, '0')}-${sd[1]!.padStart(2, '0')}`
      }
    }
  }

  const problems: string[] = []
  const fields: RowFields[] = []
  let totals: ParsedPurchaseFile['totals'] = null

  for (let i = headerAt + 1; i < rows.length; i++) {
    const r = rows[i]!
    const rowNumber = i + 1
    let card = text(cell(r, c.card))
    if (!card) {
      // The unlabelled totals row: numbers under Quantity / Gross / Net and nothing else.
      const litres = num(cell(r, c.qty))
      if (litres != null && !totals) totals = { litres, grossMinor: num(cell(r, c.gross)) != null ? toMinor(cell(r, c.gross)) : null, netMinor: num(cell(r, c.net)) != null ? toMinor(cell(r, c.net)) : null }
      continue
    }
    if (typeof cell(r, c.card) === 'number' && card.length < 4) card = card.padStart(4, '0')
    const localDate = isoDay(cell(r, c.date))
    const litres = num(cell(r, c.qty))
    if (!localDate || litres == null || num(cell(r, c.gross)) == null) {
      problems.push(`Row ${rowNumber} (card ${card}) was skipped: ${!localDate ? 'the date could not be read' : litres == null ? 'no litres' : 'no amount'}.`)
      continue
    }
    const grossMinor = toMinor(cell(r, c.gross))
    const discountMinor = toMinor(cell(r, c.discount))
    fields.push({
      rowNumber,
      card,
      localDate,
      localTime: hhmm(cell(r, c.time)),
      station: text(cell(r, c.station)),
      city: text(cell(r, c.city)),
      region: text(cell(r, c.region)).toUpperCase(),
      productRaw: text(cell(r, c.product)),
      litres,
      grossMinor,
      discountMinor,
      netMinor: c.net >= 0 && num(cell(r, c.net)) != null ? toMinor(cell(r, c.net)) : grossMinor - discountMinor,
      gstMinor: toMinor(cell(r, c.gst)),
      pstMinor: toMinor(cell(r, c.pst)),
      odometerRaw: optional(r, c.odometer),
      miscRaw: optional(r, c.misc),
      driverRaw: [optional(r, c.driver1), optional(r, c.driver2)].filter(Boolean).join(' / ') || null,
      raw: rawOf(rows[headerAt]!, r),
    })
  }

  if (totals && fields.length) {
    const sumL = Math.round(fields.reduce((s, p) => s + p.litres, 0) * 100) / 100
    const sumNet = fields.reduce((s, p) => s + p.netMinor, 0)
    const sumGross = fields.reduce((s, p) => s + p.grossMinor, 0)
    const off = (totals.litres != null && Math.abs(totals.litres - sumL) > 0.05) || (totals.netMinor != null && totals.netMinor !== sumNet) || (totals.grossMinor != null && totals.grossMinor !== sumGross)
    if (off) problems.push(`The file's own totals (${totals.litres} L, ${((totals.netMinor ?? 0) / 100).toFixed(2)}) do not match the purchases in it (${sumL} L, ${(sumNet / 100).toFixed(2)}). Check nothing was cut off.`)
  }

  return finish(fields, { account, statementDate, totals, problems })
}

const money = (minor: number) => `$${(minor / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * Split Location cells. Canada: address, city, XX. US "Purchases by Card": site code "ND0056" plus the stop name
 * (one cell or two), with the state in the site-code prefix.
 */
function placeOf(cells: string[]): { station: string; city: string; region: string } {
  const place = [...cells]
  if (place.length > 1 && /^[A-Za-z]{2}$/.test(place[place.length - 1]!)) {
    const region = place.pop()!.toUpperCase()
    const station = (place.shift() ?? '').replace(/^[PR]\s+(?=\S)/, '')
    return { station, city: place.join(' '), region }
  }
  const joined = place.join(' ').replace(/\s+/g, ' ').trim()
  const site = /^([A-Za-z]{2})(\d+)\s*(.*)$/.exec(joined)
  if (site) {
    const name = site[3]!.trim()
    return { station: name || `${site[1]!.toUpperCase()}${site[2]}`, city: name, region: site[1]!.toUpperCase() }
  }
  const station = (place.shift() ?? '').replace(/^[PR]\s+(?=\S)/, '')
  return { station, city: place.join(' '), region: '' }
}

/**
 * The "Purchase Details by Card" report (Canada) and "U.S. Purchases by Card" report. Date and time share one cell,
 * "Amount $" is the final price (tax and discount inside, no split). Canada spreads Location over address / city /
 * province; the US report uses a site code (state + number) and a stop name. Rows are grouped by card with a
 * "Total for Card" row each and a "Grand Total" at the end; the rows must add up to those totals or nothing is saved.
 */
function parseCardReport(rows: Cell[][], headerAt: number): ParsePurchasesResult {
  const headerCells = rows[headerAt]!
  const header = headerCells.map(norm)
  const col = (match: (h: string) => boolean) => header.findIndex(match)
  const volumeCols = header.map((h, i) => (h.startsWith('volume') || h.startsWith('quantity') ? i : -1)).filter((i) => i >= 0)
  // US report has Volume (L) empty and Volume (US GAL) filled — prefer gallons when that column exists.
  const galCol = volumeCols.find((i) => /\(g|gal/.test(header[i]!))
  const c = {
    card: col((h) => h.startsWith('card')),
    driver: col((h) => h.startsWith('driver')),
    date: col((h) => h === 'purchase date'),
    product: col((h) => h === 'product' || h.startsWith('product ')),
    volume: galCol ?? volumeCols[0] ?? -1,
    amount: col((h) => h.startsWith('amount')),
    location: col((h) => h === 'location'),
    misc: col((h) => h.startsWith('misc')),
    odometer: col((h) => h === 'odometer'),
  }
  const missing = (['card', 'date', 'product', 'volume', 'amount', 'location'] as const).filter((k) => c[k] < 0)
  if (missing.length) return { ok: false, error: `Columns not found in the file: ${missing.join(', ')}.` }
  // "Volume (L)" in Canada; a report in US gallons is converted here, in code.
  const perUnit = galCol != null ? GALLON_L : 1
  const locationEnd = Math.min(...[c.misc, c.odometer].filter((i) => i > c.location), Number.MAX_SAFE_INTEGER)

  let account: string | null = null
  let period: [string, string] | null = null
  for (const r of rows.slice(0, headerAt)) {
    for (const v of r) {
      const s = text(v)
      account ??= /Account:\s*(\d+)/i.exec(s)?.[1] ?? null
      const sel = /Purchase date\s+(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/i.exec(s)
      if (sel) period ??= [sel[1]!, sel[2]!]
    }
  }

  const cell = (r: Cell[], i: number): Cell => (i >= 0 ? r[i] : null)
  const problems: string[] = []
  const fields: RowFields[] = []
  const cardTotals = new Map<string, { litres: number | null; amountMinor: number | null }>()
  let grand: { litres: number | null; amountMinor: number | null } | null = null
  let lastCard: string | null = null
  const totalOf = (r: Cell[]) => ({ litres: num(cell(r, c.volume)), amountMinor: num(cell(r, c.amount)) != null ? toMinor(cell(r, c.amount)) : null })

  for (let i = headerAt + 1; i < rows.length; i++) {
    const r = rows[i]!
    const rowNumber = i + 1
    const labels = r.map(text)
    // Canada prints "Total for Card 0003"; the US report prints only "Total for Card".
    const totalLabel = labels.find((s) => /^Total for Card\b/i.test(s))
    if (totalLabel) {
      const named = /^Total for Card\s+(\S+)/i.exec(totalLabel)?.[1]
      const forCard = named && !/^total$/i.test(named) ? named : lastCard
      if (forCard) cardTotals.set(forCard, totalOf(r))
      continue
    }
    if (labels.some((s) => /^Grand Total/i.test(s))) {
      grand = totalOf(r)
      continue
    }
    let card = text(cell(r, c.card))
    if (!card) continue
    if (typeof cell(r, c.card) === 'number' && card.length < 4) card = card.padStart(4, '0')
    // PDF bleed: date glued onto the card cell ("0003 2026/10/14") when columns were too tight.
    const cardDate = /^(\d{3,})\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)$/.exec(card)
    if (cardDate) card = cardDate[1]!

    const when = cardDate ? cardDate[2]! : cell(r, c.date)
    let localDate: string | null = null
    let localTime: string | null = null
    if (typeof when === 'number') {
      localDate = isoDay(Math.floor(when))
      localTime = hhmm(when % 1)
    } else {
      const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?/.exec(text(when))
      if (m) {
        localDate = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`
        localTime = m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : null
      }
      // After a bad column split the time sits alone in the date column ("19:29:00").
      if (!localTime && cardDate) localTime = hhmm(cell(r, c.date))
    }
    const volume = num(cell(r, c.volume))
    const amount = num(cell(r, c.amount))
    if (!localDate || volume == null || amount == null) {
      problems.push(`Row ${rowNumber} (card ${card}) was skipped: ${!localDate ? 'the date could not be read' : volume == null ? 'no litres' : 'no amount'}.`)
      continue
    }

    const { station, city, region } = placeOf(r.slice(c.location, locationEnd).map(text).filter(Boolean))
    const driver = text(cell(r, c.driver))
    const amountMinor = toMinor(amount)
    const raw = rawOf(headerCells, r)
    if (region || city) Object.assign(raw, { City: city || null, Region: region || null })
    lastCard = card
    fields.push({
      rowNumber,
      card,
      localDate,
      localTime,
      station,
      city,
      region,
      productRaw: text(cell(r, c.product)),
      litres: Math.round(volume * perUnit * 1000) / 1000,
      grossMinor: amountMinor,
      discountMinor: 0,
      netMinor: amountMinor,
      gstMinor: 0,
      pstMinor: 0,
      odometerRaw: text(cell(r, c.odometer)) || null,
      miscRaw: text(cell(r, c.misc)) || null,
      driverRaw: driver && driver !== '.' ? driver : null,
      raw,
    })
  }

  // The report's own totals, per card and overall, against the rows (non-fuel lines included: the totals count them).
  const sum = (list: RowFields[]) => ({ litres: Math.round(list.reduce((s, p) => s + p.litres / perUnit, 0) * 100) / 100, amountMinor: list.reduce((s, p) => s + p.netMinor, 0) })
  const disagrees = (want: { litres: number | null; amountMinor: number | null }, got: { litres: number; amountMinor: number }) =>
    (want.litres != null && Math.abs(want.litres - got.litres) > 0.005) || (want.amountMinor != null && want.amountMinor !== got.amountMinor)
  const off: string[] = []
  for (const [card, want] of cardTotals) {
    const got = sum(fields.filter((f) => f.card === card))
    if (disagrees(want, got)) off.push(`card ${card}: the report says ${want.litres ?? '?'} L and ${want.amountMinor != null ? money(want.amountMinor) : '?'}, its rows add up to ${got.litres} L and ${money(got.amountMinor)}`)
  }
  const all = sum(fields)
  if (grand && disagrees(grand, all)) off.push(`all cards: the report says ${grand.litres ?? '?'} L and ${grand.amountMinor != null ? money(grand.amountMinor) : '?'}, its rows add up to ${all.litres} L and ${money(all.amountMinor)}`)
  if (off.length) return { ok: false, error: `The report's totals do not match its rows, so nothing was saved (${off.slice(0, 3).join('; ')}${off.length > 3 ? `; ${off.length - 3} more` : ''}). Download it again and check it is complete.` }

  return finish(fields, { account, statementDate: null, totals: grand ? { litres: grand.litres, grossMinor: grand.amountMinor, netMinor: grand.amountMinor } : null, problems, period })
}
