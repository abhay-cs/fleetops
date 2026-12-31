// Business days are Winnipeg days (America/Winnipeg), even though timestamps are stored in UTC.
export const TZ = 'America/Winnipeg'

/** Offset of `tz` from UTC in minutes at instant `ms` (e.g. -300 for CDT). */
export function tzOffsetMinutes(ms: number, tz = TZ): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(ms))
  const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT'
  const m = name.match(/GMT([+-])(\d{2}):?(\d{2})?/)
  if (!m) return 0
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0))
}

/** UTC instants bounding a local calendar day. */
export function localDayBounds(day: string, tz = TZ): { start: string; end: string } {
  const noonUtc = Date.parse(`${day}T12:00:00Z`)
  const offset = tzOffsetMinutes(noonUtc, tz)
  const start = Date.parse(`${day}T00:00:00Z`) - offset * 60_000
  return { start: new Date(start).toISOString(), end: new Date(start + 86_400_000 - 1).toISOString() }
}

/** Local calendar date (YYYY-MM-DD) of an instant. */
export function localDay(ms: number, tz = TZ): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const
