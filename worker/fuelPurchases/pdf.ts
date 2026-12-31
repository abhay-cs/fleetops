// The Petro-Pass "Purchase Details by Card" report as a PDF, turned into the same rows its Excel download has, so one parser
// reads both. The PDF is text (no scan): each piece of text has a position, and the header line says where each column
// starts. Text is put in the column it starts in; a piece that runs across two columns ("30.00 10000004": amount and
// document number) is split. A line with no card under a purchase is its wrapped address or Misc and joins that row.
import { getDocumentProxy } from 'unpdf'
import type { Cell } from '../../shared/fuelPurchases'

export interface PdfText {
  str: string
  x: number
  y: number
  width: number
}

export class PdfError extends Error {}

const LABELS = ['Card #', 'Driver Name', 'Purchase Date', 'Product', 'Volume', 'Quantity', 'Amount $', 'Document #', 'Location', 'Misc', 'MISC.', 'Odometer']
/** Location holds address, city and province or state as three separate pieces of text; the Excel has three columns. */
const LOCATION_CELLS = 3
/**
 * Numbers and dates are often a little left of their heading (right-aligned). The US "Purchases by Card" PDF puts the
 * date ~9pt left of "Purchase Date" and "(US GAL)" just left of the second Volume heading — 6 was too tight.
 */
const LEAD = 14

interface Column {
  label: string
  x: number
}

/** Text on (nearly) the same baseline, top of the page first, left to right. */
function lines(items: PdfText[]): PdfText[][] {
  const out: { y: number; items: PdfText[] }[] = []
  for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = out[out.length - 1]
    if (line && Math.abs(line.y - it.y) <= 4) line.items.push(it)
    else out.push({ y: it.y, items: [it] })
  }
  return out.map((l) => l.items.sort((a, b) => a.x - b.x))
}

/** Words of a piece of text, each with where it starts (estimated from its share of the characters). */
function words(it: PdfText): PdfText[] {
  const out: PdfText[] = []
  for (const m of it.str.matchAll(/\S+/g)) out.push({ str: m[0], x: it.x + (it.width * m.index) / Math.max(it.str.length, 1), y: it.y, width: 0 })
  return out
}

/** Header pieces → columns. One piece can hold two headings ("Amount $ Document #"). */
function columnsOf(header: PdfText[]): Column[] {
  const cols: Column[] = []
  for (const it of header) {
    const starts = LABELS.flatMap((label) => {
      const at = it.str.indexOf(label)
      return at >= 0 ? [{ label, at }] : []
    }).sort((a, b) => a.at - b.at)
    if (!starts.length || starts[0]!.at > 0) starts.unshift({ label: it.str.slice(0, starts[0]?.at ?? undefined).trim(), at: 0 })
    for (const s of starts) if (s.label) cols.push({ label: s.label, x: it.x + (it.width * s.at) / Math.max(it.str.length, 1) })
  }
  return cols.sort((a, b) => a.x - b.x)
}

const columnAt = (cols: Column[], x: number) => {
  let i = 0
  while (i + 1 < cols.length && x >= cols[i + 1]!.x - LEAD) i++
  return i
}

/** Pages of positioned text → rows of cells, header row included, like the report's Excel download. */
export function pdfPagesToRows(pages: PdfText[][]): Cell[][] {
  const rows: Cell[][] = []
  let headerWritten = false
  let cardCol = -1
  for (const page of pages) {
    const pageLines = lines(page)
    const headerAt = pageLines.findIndex((l) => l.some((t) => t.str.includes('Card #')) && l.some((t) => t.str.includes('Product')))
    if (headerAt < 0) continue
    const cols = columnsOf(pageLines[headerAt]!)
    const locationCol = cols.findIndex((c) => c.label === 'Location')
    cardCol = cols.findIndex((c) => c.label === 'Card #')
    // Cell index of each column: Location takes three cells.
    const cellOf = (col: number) => col + (locationCol >= 0 && col > locationCol ? LOCATION_CELLS - 1 : 0)
    const width = cellOf(cols.length - 1) + 1

    let next = headerAt + 1
    // A units line under the headings: "(L)" under Volume.
    const units = pageLines[next]
    if (units && units.every((t) => /^\(.*\)$/.test(t.str.trim()))) {
      for (const t of units) cols[columnAt(cols, t.x)]!.label += ` ${t.str.trim()}`
      next++
    }
    if (!headerWritten) {
      for (const l of pageLines.slice(0, headerAt)) rows.push([l.map((t) => t.str.trim()).join(' ')])
      const header: Cell[] = Array(width).fill(null)
      cols.forEach((c, i) => (header[cellOf(i)] = c.label))
      rows.push(header)
      headerWritten = true
    }

    let last: { cells: Cell[]; xs: number[] } | null = null
    for (const line of pageLines.slice(next)) {
      const cells: Cell[] = Array(width).fill(null)
      const locationXs: number[] = []
      const put = (i: number, s: string) => (cells[i] = cells[i] ? `${cells[i]} ${s}` : s)
      for (const it of line) {
        const col = columnAt(cols, it.x)
        const parts = columnAt(cols, it.x + it.width - 1) !== col ? words(it) : [it]
        for (const p of parts) {
          const c = columnAt(cols, p.x)
          if (c === locationCol) {
            // Address, city, province: one cell each, in order.
            const slot = Math.min(locationXs.length, LOCATION_CELLS - 1)
            if (locationXs.length < LOCATION_CELLS) locationXs.push(p.x)
            put(cellOf(c) + slot, p.str.trim())
          } else put(cellOf(c), p.str.trim())
        }
      }
      const isPurchase = !!cells[cellOf(cardCol)]
      const isLabelled = cells.some((v) => /total/i.test(String(v ?? '')))
      if (!isPurchase && !isLabelled && last) {
        // Wrapped text under a purchase: add it to the cell it sits under.
        for (const it of line) {
          const c = columnAt(cols, it.x)
          let i = cellOf(c)
          if (c === locationCol) {
            const nearest = last.xs.reduce((best, x, k) => (Math.abs(x - it.x) < Math.abs(last!.xs[best]! - it.x) ? k : best), 0)
            i += nearest
          }
          last.cells[i] = last.cells[i] ? `${last.cells[i]} ${it.str.trim()}` : it.str.trim()
        }
        continue
      }
      rows.push(cells)
      last = isPurchase ? { cells, xs: locationXs } : null
    }
  }
  return rows
}

export async function readPdf(bytes: Uint8Array): Promise<Cell[][]> {
  let pages: PdfText[][]
  try {
    const doc = await getDocumentProxy(bytes)
    pages = []
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent()
      pages.push(
        content.items.flatMap((it) => ('str' in it && it.str.trim() ? [{ str: it.str, x: it.transform[4] as number, y: it.transform[5] as number, width: it.width }] : [])),
      )
    }
  } catch {
    throw new PdfError('That file could not be opened as a PDF.')
  }
  if (!pages.some((p) => p.length)) throw new PdfError('This PDF has no text in it (it may be a scan). Download the report from Petro-Pass again, as Excel or PDF.')
  const rows = pdfPagesToRows(pages)
  if (!rows.length) throw new PdfError('This PDF is not the Petro-Pass "Purchase Details by Card" report: no Card # and Product headings.')
  return rows
}
