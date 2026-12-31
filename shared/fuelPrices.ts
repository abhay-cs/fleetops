import { CANADA, REGIONS } from './match'
import { LITRES_PER_US_GALLON } from './units'

// Morning fuel-stop price lists. Three partner CSVs, detected from the header:
// Petro-Pass Canada ($/L, price excl. GST/HST), Cardlock ($/L), Petro-Pass US ($/gal, card index price).
// Rates are integer micro-units of the currency (× 1,000,000) so four decimal places survive. 2.4742 → 2474200.

export const FUEL_PRICE_NETWORKS = ['petro_pass_ca', 'cardlock', 'petro_pass_us'] as const
export type FuelPriceNetwork = (typeof FUEL_PRICE_NETWORKS)[number]

export const NETWORK_LABEL: Record<FuelPriceNetwork, string> = {
  petro_pass_ca: 'Petro-Pass Canada',
  cardlock: 'Cardlock',
  petro_pass_us: 'Petro-Pass US',
}

/** Avoid when a pinned stop is more than this far above the cheapest pinned peer (same network, region, product). */
export const AVOID_MICRO = { L: 80_000, gal: 300_000 } as const // 8¢/L, 30¢/gal

export const AVOID_RULE =
  'Go is the cheapest pinned stop in that province or state. Avoid is more than 8¢/L (Canada and Cardlock) or 30¢/gal (US) above it.'

export type FuelPriceUploadStatus = 'applied' | 'empty' | 'failed' | 'skipped'

export interface ParsedFuelQuote {
  siteKey: string
  name: string
  region: string
  city: string | null
  storeNo: string | null
  /** US report Loc Type (CORP / FRAN). Canada and Cardlock files have none. */
  locType: string | null
  product: string
  asOf: string
  priceMicro: number
  baseMicro: number | null
  taxMicro: number | null
  retailMicro: number | null
  savingsMicro: number | null
  totalMicro: number | null
  defMicro: number | null
  /** Cardlock GST/HST/FNT. Null on Petro-Pass, which publishes a price excluding those taxes. */
  gstMicro: number | null
  /** Cardlock PST/QST. */
  pstMicro: number | null
}

export interface ParsedFuelFile {
  network: FuelPriceNetwork
  asOf: string
  account: string | null
  productLabel: string | null
  currency: 'CAD' | 'USD'
  unit: 'L' | 'gal'
  quotes: ParsedFuelQuote[]
  /** Recognized report with nothing to apply (unknown account, empty body). Stored prices stay as they are. */
  emptyReason: string | null
}

export type ParseFuelFileResult = { ok: true; file: ParsedFuelFile } | { ok: false; error: string }

/** "2.4742" → 2474200. Zero is a real tax cell. Null for blanks and anything that is not a plain decimal. */
export function parsePriceMicro(raw: string): number | null {
  const v = raw.trim()
  if (!v) return null
  const m = /^(\d+)(?:\.(\d+))?$/.exec(v)
  if (!m) return null
  const whole = m[1] ?? '0'
  const frac = (m[2] ?? '').padEnd(7, '0')
  const micro = Number(whole) * 1_000_000 + Number(frac.slice(0, 6)) + (Number(frac[6] ?? '0') >= 5 ? 1 : 0)
  return Number.isSafeInteger(micro) ? micro : null
}

export function addMicro(a: number | null, b: number | null): number | null {
  if (a == null && b == null) return null
  return (a ?? 0) + (b ?? 0)
}

/** CAD per litre, from a USD-per-gallon card price and a Bank of Canada micro-rate. Rounded for display only. */
export function usdPerGallonToCadPerLitreMicro(priceMicro: number, rateMicro: number): number {
  return Math.round((priceMicro * rateMicro) / 1_000_000 / LITRES_PER_US_GALLON)
}

/** CAD per US gallon, from a USD-per-gallon card price and a Bank of Canada micro-rate. Display only. */
export function cadPerUsGallonMicro(priceMicro: number, rateMicro: number): number {
  return Math.round((priceMicro * rateMicro) / 1_000_000)
}

/** CAD per US gallon from a CAD-per-litre price. Display only. */
export function perUsGallonFromLitreMicro(pricePerLitreMicro: number): number {
  return Math.round(pricePerLitreMicro * LITRES_PER_US_GALLON)
}

/** Diesel tab: any diesel product, including US biodiesel blends. MN pumps are often bio-only. */
export function isDefaultDiesel(network: FuelPriceNetwork, product: string): boolean {
  const p = product.toUpperCase()
  if (network === 'petro_pass_us') return p.includes('DIESEL') || p.includes('ULSD') || p.includes('DSL')
  if (network === 'cardlock') return p.startsWith('DIESEL')
  return p.includes('DIESEL') || p.startsWith('D1')
}

export function formatFuelRate(micro: number | null | undefined, currency: 'CAD' | 'USD', unit: 'L' | 'gal'): string {
  if (micro == null) return '—'
  const sym = currency === 'USD' ? 'US$' : '$'
  return `${sym}${(micro / 1_000_000).toFixed(4)}/${unit}`
}

/** Signed move in cents of the file's unit: +12.1¢/L. */
export function formatFuelDelta(deltaMicro: number | null | undefined, unit: 'L' | 'gal'): string {
  if (deltaMicro == null) return '—'
  const cents = deltaMicro / 10_000
  const sign = cents > 0 ? '+' : ''
  return `${sign}${cents.toFixed(1)}¢/${unit}`
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i] ?? ''
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some((x) => x.trim())) rows.push(row)
      row = []
    } else cell += c
  }
  if (cell.length || row.length) {
    row.push(cell)
    if (row.some((x) => x.trim())) rows.push(row)
  }
  return rows
}

function headerValue(text: string, label: string): string | null {
  const re = new RegExp(`^\\s*${label}\\s*:\\s*(.+)$`, 'i')
  for (const line of text.split(/\r?\n/)) {
    const first = collapse((line.split(',')[0] ?? '').replace(/\s+/g, ' '))
    const m = re.exec(first)
    const value = m?.[1]
    if (value) return collapse(value)
  }
  return null
}

function notFoundLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const first = collapse(line.split(',')[0] ?? '')
    if (/not found/i.test(first)) return first
  }
  return null
}

function dateInText(text: string): string | null {
  return /As of:\s*(\d{4}-\d{2}-\d{2})/i.exec(text)?.[1] ?? null
}

export function dateInFilename(filename: string): string | null {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(filename)
  const d = m?.[1]
  if (!d) return null
  const [y, mo, day] = d.split('-').map(Number)
  if (!y || !mo || !day || mo < 1 || mo > 12 || day < 1 || day > 31) return null
  return d
}

function dedupe(quotes: ParsedFuelQuote[]): ParsedFuelQuote[] {
  const map = new Map<string, ParsedFuelQuote>()
  for (const q of quotes) map.set(`${q.siteKey}\0${q.product}\0${q.asOf}`, q)
  return [...map.values()]
}

function parseCanada(text: string): ParseFuelFileResult {
  const asOf = dateInText(text)
  if (!asOf) return { ok: false, error: 'Petro-Pass Canada file has no “As of” date.' }
  const product = headerValue(text, 'Product') ?? 'DIESEL'
  const account = headerValue(text, 'Account')
  const quotes: ParsedFuelQuote[] = []
  // Columns are found from the heading row ("SITE NAME", "Prv"), page by page: since Oct 2026 the list starts each row
  // with a SITE NUMBER and ends with an effective date and time. Price, FCT+FET, CBN+PFT+UTT and base follow Prv.
  // Before any heading, the old layout: name, province, price, ... from the first column.
  let cols = { siteNo: -1, name: 0, region: 1 }
  for (const row of parseCsv(text)) {
    const cells = row.map((c) => collapse(c).toUpperCase())
    const nameAt = cells.indexOf('SITE NAME')
    const prvAt = cells.indexOf('PRV')
    if (nameAt >= 0 && prvAt > nameAt) {
      cols = { siteNo: cells.indexOf('NUMBER'), name: nameAt, region: prvAt }
      continue
    }
    const name = collapse(row[cols.name] ?? '')
    const region = collapse(row[cols.region] ?? '').toUpperCase()
    const at = cols.region + 1
    const price = parsePriceMicro(row[at] ?? '')
    if (!name || name.startsWith('-') || /site name/i.test(name)) continue
    if (!/^[A-Z]{2}$/.test(region) || price == null) continue
    const fct = parsePriceMicro(row[at + 1] ?? '')
    const cbn = parsePriceMicro(row[at + 2] ?? '')
    const base = parsePriceMicro(row[at + 3] ?? '')
    const siteNo = cols.siteNo >= 0 ? collapse(row[cols.siteNo] ?? '') : ''
    quotes.push({
      // Name + province, as before, so a stop keeps its price history across the two layouts.
      siteKey: `${name.toUpperCase()}|${region}`,
      name: name.toUpperCase(),
      region,
      city: null,
      storeNo: /^\d+$/.test(siteNo) ? siteNo : null,
      locType: null,
      product,
      asOf,
      priceMicro: price,
      baseMicro: base,
      taxMicro: addMicro(fct, cbn),
      retailMicro: null,
      savingsMicro: null,
      totalMicro: null,
      defMicro: null,
      gstMicro: null,
      pstMicro: null,
    })
  }
  const emptyReason = quotes.length ? null : (notFoundLine(text) ?? 'No prices in this file.')
  return {
    ok: true,
    file: { network: 'petro_pass_ca', asOf, account, productLabel: product, currency: 'CAD', unit: 'L', quotes: dedupe(quotes), emptyReason },
  }
}

function colIndex(header: string[], name: string): number {
  const want = name.toLowerCase()
  return header.findIndex((h) => h.trim().toLowerCase() === want)
}

function parseCardlock(text: string, filename: string): ParseFuelFileResult {
  const asOf = dateInFilename(filename)
  if (!asOf) return { ok: false, error: 'Cardlock file needs a date in the filename (YYYY-MM-DD).' }
  const rows = parseCsv(text)
  const header = rows[0]
  if (!header) return { ok: false, error: 'Cardlock file is empty.' }
  const iProduct = colIndex(header, 'Product')
  const iRegion = colIndex(header, 'Region')
  const iName = colIndex(header, 'Name')
  const iNet = colIndex(header, 'Net Price')
  const iFet = colIndex(header, 'FET')
  const iPft = colIndex(header, 'PFT')
  const iPct = colIndex(header, 'PCT')
  const iLocal = colIndex(header, 'LOCAL')
  const iPrice = colIndex(header, 'Price/Ltr')
  const iGst = colIndex(header, 'GST/HST/FNT')
  const iPst = colIndex(header, 'PST/QST')
  const iTotal = colIndex(header, 'Total Price')
  if (iName < 0 || iPrice < 0 || iProduct < 0) return { ok: false, error: 'Cardlock file is missing Product, Name, or Price/Ltr.' }
  const quotes: ParsedFuelQuote[] = []
  for (const row of rows.slice(1)) {
    const name = collapse(row[iName] ?? '')
    const price = parsePriceMicro(row[iPrice] ?? '')
    const product = collapse(row[iProduct] ?? '')
    if (!name || price == null || !product) continue
    const region = collapse(iRegion >= 0 ? (row[iRegion] ?? '') : '').toUpperCase() || '—'
    const taxes = [iFet, iPft, iPct, iLocal].reduce<number | null>((sum, i) => addMicro(sum, i >= 0 ? parsePriceMicro(row[i] ?? '') : null), null)
    quotes.push({
      siteKey: name.toUpperCase(),
      name: name.toUpperCase(),
      region,
      city: region === '—' ? null : region,
      storeNo: null,
      locType: null,
      product: product.toUpperCase(),
      asOf,
      priceMicro: price,
      baseMicro: iNet >= 0 ? parsePriceMicro(row[iNet] ?? '') : null,
      taxMicro: taxes,
      retailMicro: null,
      savingsMicro: null,
      totalMicro: iTotal >= 0 ? parsePriceMicro(row[iTotal] ?? '') : null,
      defMicro: null,
      gstMicro: iGst >= 0 ? parsePriceMicro(row[iGst] ?? '') : null,
      pstMicro: iPst >= 0 ? parsePriceMicro(row[iPst] ?? '') : null,
    })
  }
  return {
    ok: true,
    file: {
      network: 'cardlock',
      asOf,
      account: null,
      productLabel: null,
      currency: 'CAD',
      unit: 'L',
      quotes: dedupe(quotes),
      emptyReason: quotes.length ? null : 'No prices in this file.',
    },
  }
}

// Petro-Pass has reshaped these headers before (Canada, Oct 2026), so the US table is found by what its columns are
// called, not by where the first "Loc Type" cell sits: names are compared without case, spacing or punctuation, a few
// spellings count as the same column, and a heading wrapped onto the next one or two lines is joined back together.
const US_COLUMNS = {
  loc: ['loctype', 'loctypecode', 'type'],
  store: ['storeno', 'storenumber', 'storenum', 'storeid', 'siteno', 'sitenumber'],
  name: ['travelcenter', 'travelcentre', 'sitename', 'storename', 'name'],
  state: ['state', 'st', 'stateprovince'],
  city: ['citystate', 'city'],
  product: ['product', 'productname', 'productdescription'],
  eff: ['effdate', 'effectivedate'],
  index: ['indexprice', 'yourprice', 'cardprice', 'index', 'netprice', 'indexpricegal'],
  retail: ['retailprice', 'retail'],
  savings: ['savings', 'saving'],
  def: ['defprice', 'def'],
} as const

const headKey = (cell: string) => collapse(cell).toLowerCase().replace(/[^a-z0-9]/g, '')

function usColumns(header: string[]): Record<keyof typeof US_COLUMNS, number> {
  const keys = header.map(headKey)
  const out = {} as Record<keyof typeof US_COLUMNS, number>
  for (const f of Object.keys(US_COLUMNS) as (keyof typeof US_COLUMNS)[]) out[f] = keys.findIndex((k) => (US_COLUMNS[f] as readonly string[]).includes(k))
  return out
}

function findUsHeader(rows: string[][]): { at: number; end: number; header: string[] } | null {
  // Plain one-line headings win over joined ones everywhere in the file, so a title or blank line is never merged in.
  for (let extra = 0; extra <= 2; extra++) {
    for (let i = 0; i + extra < rows.length; i++) {
      if ((rows[i] ?? []).filter((c) => collapse(c)).length < 2) continue
      const width = Math.max(...rows.slice(i, i + extra + 1).map((r) => r.length))
      const header = Array.from({ length: width }, (_, c) => rows.slice(i, i + extra + 1).map((r) => collapse(r[c] ?? '')).join(' ').trim())
      const c = usColumns(header)
      if (c.store >= 0 && c.index >= 0) return { at: i, end: i + extra, header }
    }
  }
  return null
}

function firstEffDate(rows: string[][], headerAt: number, iEff: number): string | null {
  if (iEff < 0) return null
  for (const row of rows.slice(headerAt + 1)) {
    const d = /^(\d{4}-\d{2}-\d{2})/.exec(collapse(row[iEff] ?? ''))?.[1]
    if (d) return d
  }
  return null
}

function parseUs(text: string, filename = ''): ParseFuelFileResult {
  const rows = parseCsv(text)
  const found = findUsHeader(rows)
  if (!found) {
    const seen = rows.find((r) => r.some((c) => /loc\s*type|store|index|your\s*price/i.test(c)))?.map(collapse).filter(Boolean).join(' | ')
    return { ok: false, error: `Petro-Pass US file: no price table with a store number and an index price column.${seen ? ` Columns seen: ${seen.slice(0, 200)}` : ''}` }
  }
  const headerAt = found.end
  const { loc: iLoc, store: iStore, name: iName, state: iState, city: iCity, product: iProduct, eff: iEff, index: iIndex, retail: iRetail, savings: iSavings, def: iDef } = usColumns(found.header)
  const asOf = dateInText(text) ?? firstEffDate(rows, headerAt, iEff) ?? dateInFilename(filename)
  if (!asOf) return { ok: false, error: 'Petro-Pass US file has no “As of” date.' }
  // A one-product export may carry the product only in the preamble.
  const preambleProduct = headerValue(text, 'Product')
  const fallbackProduct = preambleProduct && !/^all$/i.test(preambleProduct) ? preambleProduct : 'DIESEL'
  const quotes: ParsedFuelQuote[] = []
  for (const row of rows.slice(headerAt + 1)) {
    const storeNo = collapse(row[iStore] ?? '')
    const product = collapse(iProduct >= 0 ? (row[iProduct] ?? '') : fallbackProduct)
    const price = parsePriceMicro(row[iIndex] ?? '')
    if (!storeNo || !product || price == null) continue
    const region = collapse(iState >= 0 ? (row[iState] ?? '') : '').toUpperCase() || '—'
    const eff = iEff >= 0 ? /^(\d{4}-\d{2}-\d{2})/.exec(collapse(row[iEff] ?? ''))?.[1] : null
    quotes.push({
      siteKey: storeNo,
      name: collapse(iName >= 0 ? (row[iName] ?? '') : '') || `Store ${storeNo}`,
      region,
      city: iCity >= 0 ? collapse(row[iCity] ?? '') || null : null,
      storeNo,
      locType: iLoc >= 0 ? collapse(row[iLoc] ?? '').toUpperCase() || null : null,
      product: product.toUpperCase(),
      asOf: eff ?? asOf,
      priceMicro: price,
      baseMicro: null,
      taxMicro: null,
      retailMicro: iRetail >= 0 ? parsePriceMicro(row[iRetail] ?? '') : null,
      savingsMicro: iSavings >= 0 ? parsePriceMicro(row[iSavings] ?? '') : null,
      totalMicro: null,
      defMicro: iDef >= 0 ? parsePriceMicro(row[iDef] ?? '') : null,
      gstMicro: null,
      pstMicro: null,
    })
  }
  return {
    ok: true,
    file: {
      network: 'petro_pass_us',
      asOf,
      account: headerValue(text, 'Account'),
      productLabel: headerValue(text, 'Product'),
      currency: 'USD',
      unit: 'gal',
      quotes: dedupe(quotes),
      emptyReason: quotes.length ? null : 'No prices in this file.',
    },
  }
}

export function parseFuelPriceFile(text: string, filename: string): ParseFuelFileResult {
  const head = text.replace(/^\uFEFF/, '').slice(0, 800)
  if (/Petro-Pass Price \(Canadian/i.test(head)) return parseCanada(text)
  if (/US Site Price/i.test(head) || /USTruckPriceReport/i.test(filename)) return parseUs(text, filename)
  if (findUsHeader(parseCsv(text))) return parseUs(text, filename)
  if (/Product\s*,\s*Region\s*,\s*Name\s*,/i.test(head) || /cardlock/i.test(filename)) return parseCardlock(text, filename)
  return { ok: false, error: 'Unrecognized price file. Use a Petro-Pass Canada, Petro-Pass US, or Cardlock CSV.' }
}

export interface FuelPriceQuoteView {
  siteId: string
  network: FuelPriceNetwork
  siteKey: string
  name: string
  region: string
  city: string | null
  storeNo: string | null
  locType: string | null
  pinned: boolean
  note: string | null
  product: string
  asOf: string
  currency: 'CAD' | 'USD'
  unit: 'L' | 'gal'
  priceMicro: number
  previousAsOf: string | null
  previousPriceMicro: number | null
  baseMicro: number | null
  retailMicro: number | null
  savingsMicro: number | null
  totalMicro: number | null
  defMicro: number | null
  gstMicro: number | null
  pstMicro: number | null
}

export interface FuelPriceStop extends FuelPriceQuoteView {
  /** Grid id: one row per stop and product. */
  id: string
  signal: 'go' | 'avoid' | null
  peerGapMicro: number | null
  cadPerLitreMicro: number | null
}

export interface FuelPriceExtreme {
  name: string
  region: string
  priceMicro: number
  currency: 'CAD' | 'USD'
  unit: 'L' | 'gal'
}

export interface FuelPriceBoard {
  asOf: string | null
  uploadCount: number
  fxRateMicro: number | null
  fxRateDate: string | null
  stops: FuelPriceStop[]
  summary: {
    pinned: number
    go: number
    avoid: number
    cheapest: FuelPriceExtreme | null
    dearest: FuelPriceExtreme | null
  }
}

export interface FuelPriceFileResult {
  filename: string
  status: FuelPriceUploadStatus
  network: FuelPriceNetwork | null
  asOf: string | null
  rowCount: number
  error: string | null
}

export interface FuelPriceUploadRow {
  id: string
  filename: string
  network: FuelPriceNetwork | null
  asOf: string | null
  status: Exclude<FuelPriceUploadStatus, 'skipped'>
  rowCount: number
  error: string | null
  createdAt: string
}

export interface FuelPriceHistory {
  site: { id: string; name: string; region: string; network: FuelPriceNetwork }
  points: FuelPriceHistoryPoint[]
}

export interface FuelPriceHistoryPoint {
  asOf: string
  product: string
  priceMicro: number
  currency: 'CAD' | 'USD'
  unit: 'L' | 'gal'
  changeMicro: number | null
}

export function fuelPriceSignals(
  rows: Pick<FuelPriceQuoteView, 'siteId' | 'product' | 'network' | 'region' | 'pinned' | 'unit' | 'priceMicro'>[],
): Map<string, { signal: 'go' | 'avoid' | null; peerGapMicro: number | null }> {
  const key = (r: { siteId: string; product: string }) => `${r.siteId}\0${r.product}`
  const groups = new Map<string, typeof rows>()
  for (const r of rows) {
    if (!r.pinned) continue
    const g = `${r.network}|${r.region}|${r.product}`
    const list = groups.get(g) ?? []
    list.push(r)
    groups.set(g, list)
  }
  const out = new Map<string, { signal: 'go' | 'avoid' | null; peerGapMicro: number | null }>()
  for (const r of rows) {
    if (!r.pinned) {
      out.set(key(r), { signal: null, peerGapMicro: null })
      continue
    }
    const peers = groups.get(`${r.network}|${r.region}|${r.product}`) ?? [r]
    const cheapest = Math.min(...peers.map((p) => p.priceMicro))
    const gap = r.priceMicro - cheapest
    const limit = AVOID_MICRO[r.unit]
    out.set(key(r), { signal: gap === 0 ? 'go' : gap > limit ? 'avoid' : null, peerGapMicro: gap })
  }
  return out
}

function extreme(rows: FuelPriceStop[], pick: 'min' | 'max'): FuelPriceExtreme | null {
  const pinned = rows.filter((r) => r.pinned)
  const unit = pinned[0]?.unit
  if (!unit || pinned.some((r) => r.unit !== unit)) return null
  const row = pinned.reduce((best, r) => (pick === 'min' ? (r.priceMicro < best.priceMicro ? r : best) : r.priceMicro > best.priceMicro ? r : best))
  return { name: row.name, region: row.region, priceMicro: row.priceMicro, currency: row.currency, unit: row.unit }
}

// Fuel-stop search. A province/state code ("ND", "mb") or full name ("North Dakota") matches the stop's region exactly,
// so "ND" no longer finds Grand Forks or Sundre. Every other word matches anywhere in the stop's text, as before.
// Several regions widen (MB or SK); other words narrow (all must match).
const SEARCH_REGIONS: [string, ...string[]][] = [
  ...REGIONS.map((r) => r.keys as [string, ...string[]]),
  ['NL', 'Newfoundland and Labrador', 'Labrador'],
  ['NU', 'Nunavut'],
  ['AK', 'Alaska'],
  ['HI', 'Hawaii'],
  ['DC', 'District of Columbia'],
]
const REGION_CODES = new Set(SEARCH_REGIONS.map(([code]) => code))
const REGION_NAMES = SEARCH_REGIONS.flatMap(([code, ...names]) => names.map((n) => ({ name: n.toLowerCase(), code })))
  .filter((n) => n.name.length > 2)
  .sort((a, b) => b.name.length - a.name.length)
/** Codes that are also ordinary words: next to other words they mean the region only if the list has stops there. */
const WORD_LIKE_CODES = new Set(['ON', 'IN', 'OR', 'ME', 'OK', 'HI', 'LA', 'DE', 'CO', 'OH', 'MA', 'PA', 'ID'])

type SearchableStop = Pick<FuelPriceQuoteView, 'name' | 'region' | 'city' | 'storeNo' | 'locType' | 'product' | 'note' | 'network'> & { signal?: string | null }

// Exact only: Cardlock's Region column is a town ("LAC LA BICHE"), so a code inside it would be a false match.
function stopHasRegion(stop: SearchableStop, code: string): boolean {
  return stop.region.toUpperCase() === code
}

export function searchFuelStops<T extends SearchableStop>(stops: readonly T[], query: string): T[] {
  let text = ` ${query.toLowerCase().replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim()} `
  if (!text.trim()) return [...stops]
  const regions = new Set<string>()
  for (const { name, code } of REGION_NAMES) {
    if (text.includes(` ${name} `)) {
      regions.add(code)
      text = text.replace(` ${name} `, ' ')
    }
  }
  const tokens = text.trim().split(' ').filter(Boolean)
  const codes = tokens.filter((t) => REGION_CODES.has(t.toUpperCase()))
  const alone = codes.length === tokens.length
  const words: string[] = []
  for (const t of tokens) {
    const code = t.toUpperCase()
    if (!REGION_CODES.has(code)) words.push(t)
    else if (alone || !WORD_LIKE_CODES.has(code) || stops.some((s) => stopHasRegion(s, code))) regions.add(code)
    else words.push(t)
  }
  return stops.filter((s) => {
    if (regions.size && ![...regions].some((code) => stopHasRegion(s, code))) return false
    if (!words.length) return true
    const hay = [s.name, s.region, s.city, s.storeNo, s.locType, s.product, s.note, NETWORK_LABEL[s.network], s.signal].filter(Boolean).join(' ').toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** Signals are worked out on the whole pinned set, then search and the pinned filter narrow what is shown. */
export function assembleFuelPriceBoard(
  rows: FuelPriceQuoteView[],
  query: { pinnedOnly: boolean; region: string | null; q: string | null; fxRateMicro: number | null; fxRateDate: string | null; uploadCount: number },
): FuelPriceBoard {
  const region = query.region?.trim().toUpperCase() ?? ''
  const universe = region ? rows.filter((r) => r.region.toUpperCase() === region) : rows
  const signals = fuelPriceSignals(universe)
  let visible = query.q?.trim() ? searchFuelStops(universe, query.q) : universe
  if (query.pinnedOnly) visible = visible.filter((r) => r.pinned)
  const stops: FuelPriceStop[] = visible.map((r) => {
    const mark = signals.get(`${r.siteId}\0${r.product}`) ?? { signal: null, peerGapMicro: null }
    return {
      ...r,
      id: `${r.siteId}:${r.product}`,
      signal: mark.signal,
      peerGapMicro: mark.peerGapMicro,
      cadPerLitreMicro: r.currency === 'USD' && r.unit === 'gal' && query.fxRateMicro != null ? usdPerGallonToCadPerLitreMicro(r.priceMicro, query.fxRateMicro) : null,
    }
  })
  stops.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.priceMicro - b.priceMicro || a.name.localeCompare(b.name))

  const pinnedStops = stops.filter((s) => s.pinned)
  const asOf = universe.reduce<string | null>((max, r) => (max == null || r.asOf > max ? r.asOf : max), null)
  return {
    asOf,
    uploadCount: query.uploadCount,
    fxRateMicro: query.fxRateMicro,
    fxRateDate: query.fxRateDate,
    stops,
    summary: {
      pinned: universe.filter((r) => r.pinned).length,
      go: pinnedStops.filter((s) => s.signal === 'go').length,
      avoid: pinnedStops.filter((s) => s.signal === 'avoid').length,
      cheapest: extreme(stops, 'min'),
      dearest: extreme(stops, 'max'),
    },
  }
}

export type DriverCall = 'go' | 'ok' | 'avoid'

export interface DriverSheetLine {
  call: DriverCall
  name: string
  city: string | null
  price: string
  /** $/US gal for Canadian lists, or CAD per gallon and per litre for US lists. */
  extra: string | null
}

export interface DriverSheetGroup {
  heading: string
  lines: DriverSheetLine[]
}

/** The morning list handed to drivers. Built from pinned stops already on the board. */
export interface DriverSheet {
  title: string
  subtitle: string
  groups: DriverSheetGroup[]
  footer: string
}

const CALL_RANK: Record<DriverCall, number> = { go: 0, ok: 1, avoid: 2 }

function sheetMoney(micro: number): string {
  return `$${(micro / 1_000_000).toFixed(4)}`
}

function sheetExtra(stop: FuelPriceStop, fxRateMicro: number | null): string | null {
  if (stop.unit === 'L') return `${sheetMoney(perUsGallonFromLitreMicro(stop.priceMicro))}/US gal`
  if (stop.currency === 'USD' && stop.unit === 'gal' && fxRateMicro != null) {
    const perGal = sheetMoney(cadPerUsGallonMicro(stop.priceMicro, fxRateMicro))
    const perLitre = sheetMoney(usdPerGallonToCadPerLitreMicro(stop.priceMicro, fxRateMicro))
    return `${perGal} CAD/US gal · ${perLitre} CAD/L`
  }
  return null
}

interface PinnedGroup {
  network: FuelPriceNetwork
  region: string
  product: string
  /** Go, then stops inside the band, then Avoid; cheapest first within each. */
  rows: FuelPriceStop[]
}

/** Pinned stops grouped by list, then province or state, then product. Shared by the text sheet and the PDF. */
function groupPinned(stops: FuelPriceStop[]) {
  const pinned = stops.filter((s) => s.pinned)
  const networks = [...new Set(pinned.map((s) => s.network))]
  const productsByPlace = new Map<string, Set<string>>()
  for (const stop of pinned) {
    const key = `${stop.network}|${stop.region}`
    const set = productsByPlace.get(key) ?? new Set<string>()
    set.add(stop.product)
    productsByPlace.set(key, set)
  }
  const networkOrder = new Map(FUEL_PRICE_NETWORKS.map((network, index) => [network, index]))
  const grouped = new Map<string, FuelPriceStop[]>()
  for (const stop of pinned) {
    const key = `${stop.network}\0${stop.region}\0${stop.product}`
    const list = grouped.get(key) ?? []
    list.push(stop)
    grouped.set(key, list)
  }
  const groups: PinnedGroup[] = [...grouped.values()]
    .map((rows) => ({
      network: rows[0]!.network,
      region: rows[0]!.region,
      product: rows[0]!.product,
      rows: [...rows].sort((a, b) => CALL_RANK[a.signal ?? 'ok'] - CALL_RANK[b.signal ?? 'ok'] || a.priceMicro - b.priceMicro || a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => (networkOrder.get(a.network) ?? 0) - (networkOrder.get(b.network) ?? 0) || a.region.localeCompare(b.region) || a.product.localeCompare(b.product))
  const asOf = pinned.reduce<string | null>((max, stop) => (max == null || stop.asOf > max ? stop.asOf : max), null)
  return {
    groups,
    networks,
    asOf,
    showNetwork: networks.length > 1,
    showProduct: [...productsByPlace.values()].some((set) => set.size > 1),
  }
}

function sheetCity(stop: FuelPriceStop): string | null {
  return stop.city && stop.city.toUpperCase() !== stop.region.toUpperCase() ? stop.city : null
}

/** Pinned stops only, grouped by list then province or state. Go, then stops inside the band, then Avoid. */
export function buildDriverSheet(stops: FuelPriceStop[], opts: { productLabel: string; fxRateMicro: number | null }): DriverSheet {
  const { groups: pinnedGroups, networks, asOf, showNetwork, showProduct } = groupPinned(stops)
  const groups: DriverSheetGroup[] = pinnedGroups.map((group) => {
    const heading = [showNetwork ? NETWORK_LABEL[group.network] : null, group.region, showProduct ? group.product : null].filter(Boolean).join(' · ')
    const lines = group.rows.map((stop) => ({
      call: (stop.signal ?? 'ok') as DriverCall,
      name: stop.name,
      city: sheetCity(stop),
      price: formatFuelRate(stop.priceMicro, stop.currency, stop.unit),
      extra: sheetExtra(stop, opts.fxRateMicro),
    }))
    return { heading, lines }
  })
  const subtitle = [networks.length === 1 ? NETWORK_LABEL[networks[0]!] : null, opts.productLabel, asOf ? `as of ${asOf}` : null].filter(Boolean).join(' · ')
  return { title: 'Where to fuel', subtitle, groups, footer: AVOID_RULE }
}

export interface DriverPdfStop {
  name: string
  city: string | null
  /** Three decimals for drivers: $1.412/L, US$3.619/gal. */
  price: string
}

export interface DriverPdfGroup {
  /** Full province or state name, plus the list and product when the sheet mixes them. */
  heading: string
  /** Numbered 1, 2, 3… cheapest first; the first is the Go stop. Every pinned stop that is not Avoid. */
  choices: DriverPdfStop[]
  avoid: DriverPdfStop[]
}

/** The printable driver sheet: a ranked list per province or state, then the stops to stay away from. */
export interface DriverPdf {
  product: string
  /** Set when every pinned stop is on one list. */
  network: string | null
  asOf: string | null
  /** Short words for the rule line: "province", "state" or "province or state". */
  place: string
  /** "8¢/L", "30¢/gal" or both, for the units on the sheet. */
  avoidGap: string
  groups: DriverPdfGroup[]
}

const REGION_NAME = new Map(REGIONS.map((r) => [r.value, r.keys[1] ?? r.value]))

export function formatDriverPrice(micro: number, currency: 'CAD' | 'USD', unit: 'L' | 'gal'): string {
  const thousandths = Math.round(micro / 1_000)
  const whole = Math.floor(thousandths / 1_000)
  const frac = String(thousandths % 1_000).padStart(3, '0')
  return `${currency === 'USD' ? 'US$' : '$'}${whole}.${frac}/${unit}`
}

export function buildDriverPdf(stops: FuelPriceStop[], opts: { productLabel: string }): DriverPdf {
  const { groups: pinnedGroups, networks, asOf, showNetwork, showProduct } = groupPinned(stops)
  const toStop = (stop: FuelPriceStop): DriverPdfStop => ({ name: stop.name, city: sheetCity(stop), price: formatDriverPrice(stop.priceMicro, stop.currency, stop.unit) })
  const groups = pinnedGroups.map((group) => ({
    heading: [REGION_NAME.get(group.region) ?? group.region, showNetwork ? NETWORK_LABEL[group.network] : null, showProduct ? group.product : null].filter(Boolean).join(' · '),
    choices: group.rows.filter((s) => s.signal !== 'avoid').map(toStop),
    avoid: group.rows.filter((s) => s.signal === 'avoid').map(toStop),
  }))
  const units = new Set(pinnedGroups.flatMap((g) => g.rows.map((s) => s.unit)))
  const inCanada = pinnedGroups.some((g) => CANADA.has(g.region))
  const inUs = pinnedGroups.some((g) => !CANADA.has(g.region))
  return {
    product: opts.productLabel,
    network: networks.length === 1 ? NETWORK_LABEL[networks[0]!] : null,
    asOf,
    place: inCanada && inUs ? 'province or state' : inUs ? 'state' : 'province',
    avoidGap: [units.has('L') ? '8¢/L' : null, units.has('gal') ? '30¢/gal' : null].filter(Boolean).join(' or ') || '8¢/L',
    groups,
  }
}

/** Plain text of the driver sheet, for a message or the printed page. */
export function formatDriverSheet(sheet: DriverSheet): string {
  const lines = [sheet.title, sheet.subtitle, '']
  for (const group of sheet.groups) {
    lines.push(group.heading)
    for (const line of group.lines) {
      const place = line.city ? `  ${line.city}` : ''
      const extra = line.extra ? `  · ${line.extra}` : ''
      lines.push(`${line.call.toUpperCase()}  ${line.name}${place}  ${line.price}${extra}`)
    }
    lines.push('')
  }
  lines.push(sheet.footer)
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}
