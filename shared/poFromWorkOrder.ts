// Parts written on a work order → purchase orders, one per supplier (decided 2026-10-16). In-house jobs don't keep
// stock: the mechanic writes the part numbers, the office orders them, and each supplier's bill is its own PO linked
// back to the work order. A work order's cost is the sum of its linked POs ($0 for labour-only jobs).
// Pure, shared by the Worker and the Create POs dialog.
import type { PoFromWorkOrderGroup, TrailerInspection, WorkLine } from './types'

export interface PartDraft {
  partNumber: string | null
  description: string | null
  quantity: number
  /** The repair line the part was written on, for context in the dialog. */
  task: string | null
}

/** "2 ×", "4x", "x2", "*3", "× 2" around a part; returns the quantity and the text without it. */
function splitQuantity(text: string): { quantity: number; rest: string } {
  // "4 × 11R22.5 drive", "2 x blades", "2×blade"
  let m = /^(\d{1,3})\s*[×x*]\s+(.+)$/i.exec(text) ?? /^(\d{1,3})\s*[×*](.+)$/.exec(text)
  if (m) return { quantity: Number(m[1]), rest: m[2]!.trim() }
  // "LF9009 x2", "10000001*2", "blades × 2"; not "11R22.5" (no × / * / " x" before the number)
  m = /^(.+?)(?:\s*[×*]\s*|\s[x×]\s?)(\d{1,3})$/i.exec(text)
  if (m) return { quantity: Number(m[2]), rest: m[1]!.trim() }
  // "38 L 15W-40": litres, kept as the quantity
  m = /^(\d{1,3}(?:\.\d+)?)\s*(l|ltr|litres?|gal)\b\s*(.*)$/i.exec(text)
  if (m) return { quantity: Number(m[1]), rest: `${m[3]!.trim()} (${m[1]} ${m[2]})`.trim() }
  return { quantity: 1, rest: text }
}

/** The token that looks like a part number: letters and digits mixed, or a long digit run ("10000001", "LF9009", "123.AB4567"). */
function guessPartNumber(text: string): { partNumber: string | null; description: string | null } {
  const tokens = text.split(/\s+/)
  const code = tokens.find((t) => /\d/.test(t) && /^[A-Z0-9][A-Z0-9.\-/]*$/i.test(t) && (t.replace(/[^A-Z0-9]/gi, '').length >= 5 || /[A-Z]/i.test(t) && t.length >= 4))
  if (!code) return { partNumber: null, description: text || null }
  const description = tokens.filter((t) => t !== code).join(' ').trim()
  return { partNumber: code.replace(/[.,;]+$/, ''), description: description || null }
}

function fromText(text: string, task: string | null): PartDraft | null {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return null
  const { quantity, rest } = splitQuantity(t)
  return { ...guessPartNumber(rest), quantity, task }
}

/** "part no- 566.ER 9759*3", "Part no. 10000001": part numbers written inside free text (the Excel history). */
const PART_NO = /part\s*(?:no|number|#)\s*[.:-]?\s*([^,;\n]+)/gi

/** Every part written on a work order: its Parts used field, repair lines, the inspection's parts list, and "part no" mentions in the text. */
export function partsFromWorkOrder(wo: { lines: WorkLine[]; inspection: TrailerInspection | null; repairsText: string | null; partsUsed?: string | null }): PartDraft[] {
  const out: PartDraft[] = []
  // The "Parts used" field read off the photo (or typed at review)
  for (const piece of (wo.partsUsed ?? '').split(/[,;\n]/)) {
    const p = fromText(piece, null)
    if (p) out.push(p)
  }
  for (const l of wo.lines) for (const piece of l.partsUsed.split(/[,;\n]/)) {
    const p = fromText(piece, l.task.trim() || null)
    if (p) out.push(p)
  }
  for (const piece of wo.inspection?.partsUsed ?? []) {
    const p = fromText(piece, null)
    if (p) out.push(p)
  }
  if (!out.length && wo.repairsText) {
    for (const clause of wo.repairsText.split(/[,;\n]/)) {
      PART_NO.lastIndex = 0
      const m = PART_NO.exec(clause)
      if (!m) continue
      const { quantity, rest } = splitQuantity(m[1]!.trim())
      const before = clause.slice(0, m.index).replace(/[-–\s]+$/, '').trim()
      out.push({ partNumber: rest.replace(/\s+/g, ' ') || null, description: before || null, quantity, task: before || null })
    }
  }
  return out
}

export interface PartChoice {
  include: boolean
  vendor: string
  partNumber: string | null
  description: string | null
  quantity: number
}

const vendorKey = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ')

/** The dialog's rows → one group per supplier (same supplier however it was typed), in first-seen order; "not picked" last. */
export function groupBySupplier(rows: PartChoice[]): PoFromWorkOrderGroup[] {
  const groups = new Map<string, PoFromWorkOrderGroup>()
  for (const r of rows) {
    if (!r.include || (!r.partNumber?.trim() && !r.description?.trim())) continue
    const key = vendorKey(r.vendor)
    if (!groups.has(key)) groups.set(key, { vendor: r.vendor.trim().replace(/\s+/g, ' '), lines: [] })
    groups.get(key)!.lines.push({ partNumber: r.partNumber?.trim() || null, description: r.description?.trim() || null, quantity: r.quantity > 0 ? r.quantity : 1 })
  }
  const list = [...groups.values()]
  return [...list.filter((g) => g.vendor), ...list.filter((g) => !g.vendor)]
}

/** A PO's part lines priced so far: Σ qty × price, rounded to the cent. Null until every line has a price. */
export function linesTotalMinor(lines: { quantity: number; unitPriceMinor: number | null }[]): number | null {
  if (!lines.length || lines.some((l) => l.unitPriceMinor == null)) return null
  return lines.reduce((sum, l) => sum + Math.round(l.quantity * l.unitPriceMinor!), 0)
}
