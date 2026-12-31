// A small .xlsx reader for the weekly fuel file: the first worksheet as rows of strings and numbers. An xlsx is a zip of
// XML; this reads shared strings, inline strings and plain numbers, which is all a report export holds. Formulas keep their
// cached value. exceljs stays in scripts (it needs Node), so the Worker cannot use it.
import { strFromU8, unzipSync } from 'fflate'
import type { Cell } from '../../shared/fuelPurchases'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENTITIES[e.toLowerCase()] ?? _
  })
}

/** Text of every <t> in a block (rich-text runs are joined), skipping phonetic runs. */
function textOf(xml: string): string {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
  return [...withoutPhonetic.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1]!)).join('')
}

/** "AB" → 1 (zero-based column index). */
function colIndex(letters: string): number {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

export class XlsxError extends Error {}

export function readXlsx(bytes: Uint8Array): Cell[][] {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, { filter: (f) => /^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(f.name) })
  } catch {
    throw new XlsxError('That file could not be opened as an Excel workbook.')
  }
  const sheetName = Object.keys(files)
    .filter((n) => n.startsWith('xl/worksheets/'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0]
  if (!sheetName) throw new XlsxError('The workbook has no worksheet.')

  const shared = files['xl/sharedStrings.xml']
    ? [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!))
    : []

  const sheet = strFromU8(files[sheetName]!)
  const rows: Cell[][] = []
  for (const rowMatch of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = Number(/\br="(\d+)"/.exec(rowMatch[1]!)?.[1])
    if (!rowNo || !rowMatch[2]) continue
    const cells: Cell[] = []
    for (const c of rowMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)
      if (!ref || c[2] == null) continue
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1]
      const raw = /<v>([\s\S]*?)<\/v>/.exec(c[2])?.[1]
      let value: Cell = null
      if (type === 'inlineStr') value = textOf(c[2])
      else if (raw != null) {
        if (type === 's') value = shared[Number(raw)] ?? null
        else if (type === 'str') value = decode(raw)
        else if (type === 'b') value = raw === '1' ? 1 : 0
        else if (type === 'e') value = null
        else value = Number(raw)
      }
      cells[colIndex(ref[1]!)] = value
    }
    // Rows are 1-based and may skip empty ones: keep the sheet's own row numbers.
    while (rows.length < rowNo - 1) rows.push([])
    rows[rowNo - 1] = Array.from(cells, (v) => v ?? null)
  }
  return rows
}
