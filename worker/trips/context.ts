// What a trip edit (or a freshly read envelope) needs from D1, loaded once so the shared model can run synchronously:
// the unit list with approved aliases, the driver list with aliases, and the Bank of Canada rates.
import type { Candidate } from '../../shared/match'
import { pickRate, toCadMoney } from '../../shared/fx'
import type { EditContext } from '../../shared/tripModel'
import type { UnitKind } from '../../shared/types'
import { uuidv7 } from '../lib/ids'

export interface TripContext extends EditContext {
  /** A unit by number or approved alias, including retired ones (history keeps its numbers). */
  anyUnitIdByNumber(text: string): string | null
}

export async function loadTripContext(db: D1Database): Promise<TripContext> {
  const [units, unitAliases, drivers, driverAliases, rates] = await db.batch([
    db.prepare(`SELECT id, unit_number, kind, status FROM units`),
    db.prepare(`SELECT alias, unit_id FROM unit_aliases`),
    db.prepare(`SELECT id, name, status FROM drivers`),
    db.prepare(`SELECT alias, driver_id FROM driver_aliases`),
    db.prepare(`SELECT rate_date AS date, rate_micro AS rateMicro FROM fx_rates WHERE pair = 'USDCAD' ORDER BY rate_date`),
  ])
  const unitRows = units!.results as unknown as { id: string; unit_number: string; kind: UnitKind; status: string }[]
  const byId = new Map(unitRows.map((u) => [u.id, u]))
  const aliasOf = new Map((unitAliases!.results as unknown as { alias: string; unit_id: string }[]).map((a) => [a.alias.trim().toLowerCase(), a.unit_id]))
  const lookup = (text: string, activeOnly: boolean): string | null => {
    const t = text.trim().toLowerCase()
    if (!t) return null
    const hit = unitRows.find((u) => (!activeOnly || u.status === 'active') && u.unit_number.toLowerCase() === t)
    return hit?.id ?? aliasOf.get(t) ?? null
  }
  const driverRows = drivers!.results as unknown as { id: string; name: string; status: string }[]
  const dAliases = new Map<string, string[]>()
  for (const a of driverAliases!.results as unknown as { alias: string; driver_id: string }[]) (dAliases.get(a.driver_id) ?? dAliases.set(a.driver_id, []).get(a.driver_id)!).push(a.alias)
  const candidates: Candidate[] = driverRows.filter((d) => d.status === 'active').map((d) => ({ value: d.id, label: d.name, keys: [d.name, ...(dAliases.get(d.id) ?? [])] }))
  const fx = rates!.results as unknown as { date: string; rateMicro: number }[]

  return {
    unitIdByNumber: (t) => lookup(t, true),
    anyUnitIdByNumber: (t) => lookup(t, false),
    unitKind: (id) => byId.get(id)?.kind,
    unitNumber: (id) => byId.get(id)?.unit_number,
    driverCandidates: () => candidates,
    money: (amount, currency, date) => toCadMoney(amount, currency, 'explicit', date, currency === 'USD' ? pickRate(fx, date) : null),
    newId: () => uuidv7(),
  }
}
