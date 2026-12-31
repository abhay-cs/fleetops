// Rules for adding and editing units by hand (Units page), shared by the Worker and the edit dialog.
import type { Ownership } from './types'
import { cleanVin, normalizeOwnership } from './unitImport'

export const UNIT_FIELDS = ['unitNumber', 'unitType', 'plate', 'province', 'vin', 'modelYear', 'make', 'ownership'] as const
export type UnitField = (typeof UNIT_FIELDS)[number]
export const OWNERSHIP_OPTIONS = ['owned', 'leased', 'owner_operator'] as const

export const UNIT_COLUMN: Record<UnitField, string> = {
  unitNumber: 'unit_number',
  unitType: 'unit_type',
  plate: 'plate',
  province: 'province',
  vin: 'vin',
  modelYear: 'model_year',
  make: 'make',
  ownership: 'ownership',
}

export const isUnitField = (f: string): f is UnitField => (UNIT_FIELDS as readonly string[]).includes(f)

/** "r 2016" → "R5016": unit numbers are upper case with no spaces, except a word prefix like "TSD 6002" (as on the list). */
export function cleanUnitNumber(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim().toUpperCase()
  return /^[A-Z]{3,} \d+$/.test(t) ? t : t.replace(/\s/g, '')
}

type Cleaned = { ok: true; value: string | number | null } | { ok: false; error: string }

/** One field as typed → the stored value, or a message for the person typing it. */
export function cleanUnitField(field: UnitField, raw: string | null | undefined, thisYear = new Date().getUTCFullYear()): Cleaned {
  const s = (raw ?? '').replace(/\s+/g, ' ').trim()
  switch (field) {
    case 'unitNumber': {
      const n = cleanUnitNumber(s)
      if (!n) return { ok: false, error: 'Enter the unit number.' }
      if (n.length > 20 || !/^[A-Z0-9][A-Z0-9 -]*$/.test(n)) return { ok: false, error: 'Unit numbers use letters and digits only, like 7101 or R5016.' }
      return { ok: true, value: n }
    }
    case 'vin': {
      const v = cleanVin(s)
      if (v && v.length > 20) return { ok: false, error: 'A VIN has 17 characters.' }
      return { ok: true, value: v }
    }
    case 'modelYear': {
      if (!s) return { ok: true, value: null }
      const y = Number(s)
      if (!Number.isInteger(y) || y < 1980 || y > thisYear + 1) return { ok: false, error: `Model year should be between 1980 and ${thisYear + 1}.` }
      return { ok: true, value: y }
    }
    case 'ownership': {
      if (!s) return { ok: true, value: null }
      const o: Ownership | null = (OWNERSHIP_OPTIONS as readonly string[]).includes(s) ? (s as Ownership) : normalizeOwnership(s)
      if (!o) return { ok: false, error: 'Ownership is owned, leased or owner-operator.' }
      return { ok: true, value: o }
    }
    case 'plate':
    case 'province':
      return s.length > 40 ? { ok: false, error: 'That is too long.' } : { ok: true, value: s ? s.toUpperCase() : null }
    case 'unitType':
    case 'make':
      return s.length > 60 ? { ok: false, error: 'That is too long.' } : { ok: true, value: s || null }
  }
}

export interface NewUnitInput {
  unitNumber: string
  kind: 'truck' | 'trailer'
  unitType?: string | null
  plate?: string | null
  province?: string | null
  vin?: string | null
  modelYear?: string | null
  make?: string | null
  ownership?: string | null
}

/** A new unit's fields cleaned, or the first problem. */
export function cleanNewUnit(input: NewUnitInput): { ok: true; unit: Record<UnitField, string | number | null> & { kind: 'truck' | 'trailer' } } | { ok: false; error: string } {
  if (input.kind !== 'truck' && input.kind !== 'trailer') return { ok: false, error: 'Pick truck or trailer.' }
  const unit = { kind: input.kind } as Record<UnitField, string | number | null> & { kind: 'truck' | 'trailer' }
  for (const f of UNIT_FIELDS) {
    const r = cleanUnitField(f, input[f] == null ? null : String(input[f]))
    if (!r.ok) return r
    unit[f] = r.value
  }
  return { ok: true, unit }
}
