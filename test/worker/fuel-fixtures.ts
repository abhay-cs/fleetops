import { strToU8, zipSync } from 'fflate'
import type { Cell } from '../../shared/fuelPurchases'

// Made-up purchases in the layout of the real weekly file (title block, header with line breaks, spacer column, totals row).
export const HEADER: Cell[] = ['Card #', 'Date', '', 'Time', 'Location', 'City', 'Prov', 'Product', 'Quantity\n/Volume', 'Gross\nAmount $', 'Discount', 'Net\nAmount $', 'FET', 'PFT', 'FCT', 'Urban', 'GST/HST', 'PST', 'Odometer', 'Misc', 'Driver Name 1', 'Driver Name 2']
export const row = (card: string, date: string, time: string, station: string, city: string, prov: string, product: string, qty: number, amount: number, gst = 0): Cell[] =>
  [card, date, null, time, station, city, prov, product, qty, amount, 0, amount, 0, 0.09, 0, 0, gst, 0]
export const TITLE: Cell[][] = [[], ['Purchases Based on Statement Period 14-Oct-2026'], [], ['Account: 1000000001 - EXAMPLE TRANSPORT LTD'], [], []]
export const totals = (rows: Cell[][], litres?: number): Cell[] => [null, null, null, null, null, null, null, null, litres ?? rows.reduce((s, r) => s + (r[8] as number), 0), rows.reduce((s, r) => s + (r[9] as number), 0), 0, rows.reduce((s, r) => s + (r[11] as number), 0)]

export const P1 = row('0003', '2026/10/08', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 200, 480.5, 55.29)
export const P2 = row('0003', '2026/10/07', '17:15', '2 Prairie Rd', 'WINNIPEG', 'MB', 'DEF BULK', 40, 60, 2.86)
export const P3 = row('0017', '2026/10/09', '09:30', '3 Hwy 1', 'CALGARY', 'AB', 'DIESEL', 300, 540, 25.7)
export const P4 = row('0017', '2026/10/11', '10:00', '4 Hwy 2', 'MOOSE JAW', 'SK', 'DIESEL', 100, 190, 9)

export function xlsx(rows: Cell[][]): Uint8Array {
  const strings: string[] = []
  const sst = (s: string) => {
    let i = strings.indexOf(s)
    if (i < 0) strings.push(s), (i = strings.length - 1)
    return i
  }
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const letters = (n: number) => String.fromCharCode(65 + n)
  const sheet = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v == null || v === '' ? '' : typeof v === 'number' ? `<c r="${letters(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${letters(ci)}${ri + 1}" t="s"><v>${sst(v)}</v></c>`)).join('')}</row>`)
    .join('')
  return zipSync({
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0"?><worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    'xl/sharedStrings.xml': strToU8(`<?xml version="1.0"?><sst>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`),
  })
}

export const file = (rows: Cell[][], extra: Cell[][] = []) => xlsx([...TITLE, HEADER, ...rows, totals(rows), ...extra])

