// The fleet's two paper work orders (data/work-orders/truck-empty.JPG, trailer-empty.JPG), as data. Excel history
// keeps the old single-line shape ("legacy"). Shared by the SPA, the mock and (later) the Worker extractor.
import type { InspectionCheck, TrailerInspection } from './types'

export const WO_TEMPLATE_LABEL = { repair: 'Repair work order', trailer_inspection: 'Trailer inspection', legacy: 'Excel history' } as const

const checks = (labels: string[]): InspectionCheck[] => labels.map((label) => ({ key: label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), label, state: null, note: '' }))

/** Check lists in the order printed on the trailer sheet. */
export const REEFER_CHECKS = ['Reefer doors / panels / latches', 'Starter / battery condition', 'Alternator charging voltage', 'Battery load test', 'Belts', 'Reefer running light', 'Oil / coolant level']
export const EXTERIOR_CHECKS = ['Glad hands', 'Landing gear', 'Mud flaps', 'Marker lights', 'Stop / tail lights', 'Turn signal lights', 'Trailer body', 'Wiring', 'ABS', 'Tire condition', 'Rims', 'Fuel tank', 'Wheel hubs']
export const UNDERCARRIAGE_CHECKS = ['Slack adjusters', 'Clevis / pins', 'Air line condition', 'Brake condition', 'Air bag condition', 'Air tanks', 'Wheel seals', 'Cams / cam tubes', 'Frame', 'Crossmembers', 'Axle slide valve', 'Spring brakes', 'Door hinges / seals', 'Door latches']

/** Tire positions as printed: Left/Right × Front/Middle/Rear × Outer/Inner. */
export const TIRE_POSITIONS = ['LFO', 'LFI', 'LMO', 'LMI', 'LRO', 'LRI', 'RFO', 'RFI', 'RMO', 'RMI', 'RRO', 'RRI'] as const
export const AXLES = ['front', 'middle', 'rear'] as const

/**
 * Placeholder minimums for highlighting, in 32nds of an inch. NOT confirmed: the shop should set
 * its own (commercial vehicle rules differ by province/state and by axle).
 */
export const MIN_TREAD_32NDS = 4
export const MIN_BRAKE_32NDS = 8

export function emptyInspection(): TrailerInspection {
  return {
    reeferHours: '',
    coolant: '',
    oilAdded: '',
    safetyExpiry: null,
    reefer: checks(REEFER_CHECKS),
    exterior: checks(EXTERIOR_CHECKS),
    undercarriage: checks(UNDERCARRIAGE_CHECKS),
    reeferOilChange: { done: null, lastDone: '', dueAt: '', airFilter: '', oilFilter: '', fuelFilter: '', litresUsed: '' },
    treadDepth: Object.fromEntries(TIRE_POSITIONS.map((p) => [p, ''])),
    treadComments: '',
    brakes: { front: { lhs: '', rhs: '' }, middle: { lhs: '', rhs: '' }, rear: { lhs: '', rhs: '' } },
    psi: { lhs: '', rhs: '' },
    partsUsed: [],
    comments: '',
  }
}

const num = (s: string) => {
  const n = Number(String(s).replace(/[^0-9.]/g, ''))
  return String(s).trim() && Number.isFinite(n) ? n : null
}

/** Everything on an inspection that needs attention: checks marked ✗, and tread or brakes under the minimums. */
export function inspectionAttention(i: TrailerInspection | null): string[] {
  if (!i) return []
  const out = [...i.reefer, ...i.exterior, ...i.undercarriage].filter((c) => c.state === 'attention').map((c) => (c.note ? `${c.label} (${c.note})` : c.label))
  for (const p of TIRE_POSITIONS) {
    const d = num(i.treadDepth[p] ?? '')
    if (d != null && d < MIN_TREAD_32NDS) out.push(`Tire ${p} tread ${d}/32`)
  }
  for (const a of AXLES)
    for (const side of ['lhs', 'rhs'] as const) {
      const b = num(i.brakes[a][side])
      if (b != null && b < MIN_BRAKE_32NDS) out.push(`Brake ${a} ${side.toUpperCase()} ${b}/32`)
    }
  return out
}
