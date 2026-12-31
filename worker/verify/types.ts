// The verifier contract: record types turn their fields into claims; rules check claims against machine
// evidence and return per-field findings. New record types (trip sheets, fuel entries) only add claim builders.

export type Claim =
  /** `precision: 'day'` = the paper only has a date (work orders); 'time' = an exact moment (trip start, fuel-up). */
  | { kind: 'odometer'; field: string; unitId: string; at: string; km: number; precision: 'day' | 'time' }
  | { kind: 'trip'; unitId: string; start: string; end: string; /** 'day' when the envelope only has dates (the odometer is checked against the whole day's readings). */ precision?: 'day' | 'time'; startKm?: number; endKm?: number; driverName?: string; fields: { startKm?: string; endKm?: string; distance?: string; driver?: string } }
  | { kind: 'fuel'; unitId: string; at: string; litres: number; station?: { lat: number; lon: number; label: string } | null; region?: string | null; fields: { litres: string; location?: string } }

export type Severity = 'info' | 'warning' | 'error'

export interface Finding {
  field: string
  rule: string
  severity: Severity
  detail: string
  /** Machine evidence the finding is based on (stored as data_flags.evidence). */
  evidence: Record<string, unknown>
}

export interface OdometerReading {
  at: string
  km: number
  source: 'obd' | 'gps_distance'
}

/** Answers questions about a unit's telematics. Backed by Samsara (+ D1 cache) in the Worker, fixtures in tests. */
export interface EvidenceProvider {
  /** Reading nearest `at` (and how far away in time it is), or null when the unit has no data. */
  odometerAt(unitId: string, at: string): Promise<OdometerReading | null>
  /** Readings in a window, oldest first. */
  odometerSeries(unitId: string, from: string, to: string): Promise<OdometerReading[]>
  /** Fuel level (%) samples in a window, oldest first. */
  fuelLevels(unitId: string, from: string, to: string): Promise<{ at: string; percent: number }[]>
  /** GPS position nearest `at`. */
  positionAt(unitId: string, at: string): Promise<{ at: string; lat: number; lon: number; place: string | null; region: string | null } | null>
  /** Samsara-assigned driver names during a window. */
  driversDuring(unitId: string, from: string, to: string): Promise<string[]>
  tankLitres(unitId: string): Promise<number | null>
}
