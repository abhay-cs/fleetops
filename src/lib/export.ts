// "Export back to Excel": a manager lives in Excel, so every grid exports what is on screen
// (current filters and sort) with the same column headers as the source sheet.
export type ExportCell = string | number | boolean | Date | null

export interface ExportColumn<T> {
  header: string
  width?: number
  value: (row: T) => ExportCell
  /** Excel number format for numeric cells, e.g. '#,##0.00'. */
  format?: string
}

export interface ExportSheet<T> {
  name: string
  columns: ExportColumn<T>[]
  rows: T[]
  /** A bold totals row under the data (one cell per column). */
  totals?: ExportCell[]
  /** Lines above the header (report title, unit, month). */
  title?: string[]
  /** Label/value lines under the totals (e.g. TOTAL MILES, AVG EARNING/MILE), like the fleet's sheets. */
  summary?: [string, ExportCell][]
}

type XlsxCell = { value: ExportCell; fontWeight?: 'bold'; format?: string; type?: NumberConstructor | StringConstructor } | null

function sheetData<T>(s: ExportSheet<T>): XlsxCell[][] {
  const cell = (v: ExportCell, c: ExportColumn<T>, bold = false): XlsxCell =>
    v == null ? null : { value: v, ...(bold ? { fontWeight: 'bold' as const } : {}), ...(typeof v === 'number' && c.format ? { format: c.format } : {}) }
  const title = (s.title ?? []).map((t, i) => [{ value: t, fontWeight: i === 0 ? ('bold' as const) : undefined }, ...s.columns.slice(1).map(() => null)])
  const header = s.columns.map((c) => ({ value: c.header, fontWeight: 'bold' as const }))
  const body = s.rows.map((r) => s.columns.map((c) => cell(c.value(r), c)))
  const totals = s.totals ? [s.columns.map((c, i) => cell(s.totals![i] ?? null, c, true))] : []
  const pad = (n: number) => Array.from({ length: Math.max(0, s.columns.length - n) }, () => null)
  const summary = (s.summary ?? []).map(([label, v]) => [{ value: label, fontWeight: 'bold' as const }, v == null ? null : { value: v, ...(typeof v === 'number' ? { format: '#,##0.00' } : {}) }, ...pad(2)])
  return [...title, ...(title.length ? [s.columns.map(() => null)] : []), header, ...body, ...totals, ...(summary.length ? [s.columns.map(() => null), ...summary] : [])]
}

const widths = <T,>(columns: ExportColumn<T>[]) => columns.map((c) => ({ width: Math.max(8, Math.round((c.width ?? 120) / 7)) }))

export async function downloadXlsx<T>(name: string, sheet: string, columns: ExportColumn<T>[], rows: T[], opts: { totals?: ExportCell[]; title?: string[] } = {}) {
  await downloadWorkbook(name, [{ name: sheet, columns, rows, ...opts } as ExportSheet<unknown>])
}

/** Several sheets in one file (e.g. one sheet per truck, like the fleet's monthly workbook). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each sheet has its own row type
export async function downloadWorkbook(name: string, sheets: ExportSheet<any>[]) {
  const { default: writeXlsxFile } = await import('write-excel-file/browser')
  const names = new Set<string>()
  const data = sheets.map((s) => {
    let sheet = s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet'
    while (names.has(sheet)) sheet = `${sheet.slice(0, 28)} ${names.size}`
    names.add(sheet)
    return { data: sheetData(s), sheet, columns: widths(s.columns), stickyRowsCount: s.title?.length ? s.title.length + 2 : 1 }
  })
  await writeXlsxFile(data as never).toFile(`${name}.xlsx`)
}

function csvEscape(v: ExportCell): string {
  if (v == null) return ''
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv<T>(columns: ExportColumn<T>[], rows: T[], totals?: ExportCell[]): string {
  const lines = [columns.map((c) => csvEscape(c.header)).join(','), ...rows.map((r) => columns.map((c) => csvEscape(c.value(r))).join(','))]
  if (totals) lines.push(columns.map((_, i) => csvEscape(totals[i] ?? null)).join(','))
  return lines.join('\r\n')
}

export function downloadCsv<T>(name: string, columns: ExportColumn<T>[], rows: T[], totals?: ExportCell[]) {
  // BOM so Excel opens UTF-8 correctly
  const blob = new Blob(['﻿', toCsv(columns, rows, totals)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
