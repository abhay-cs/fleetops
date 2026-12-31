// Display formatting only. Arithmetic on money stays in integer minor units; conversion lives in the FX module.
import type { Currency, Money } from './types'

const cad = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol' })
const usd = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' })
const cadCompact = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  currencyDisplay: 'narrowSymbol',
  notation: 'compact',
  maximumFractionDigits: 1,
})
const int = new Intl.NumberFormat('en-CA')

export function formatMinor(minor: number | null | undefined, currency: Currency = 'CAD'): string {
  if (minor == null) return '—'
  return (currency === 'USD' ? usd : cad).format(minor / 100)
}

export function formatCadCompact(minor: number | null | undefined): string {
  if (minor == null) return '—'
  return cadCompact.format(minor / 100)
}

export function formatInt(n: number | null | undefined): string {
  return n == null ? '—' : int.format(n)
}

export function formatRate(micro: number | null | undefined): string {
  return micro == null ? '—' : (micro / 1_000_000).toFixed(4)
}

export function formatPercent(share: number, digits = 0): string {
  return `${(share * 100).toFixed(digits)}%`
}

/** Money as shown in grids: CAD by default, original when the global toggle says so. */
export function moneyDisplay(m: Money, mode: 'cad' | 'orig'): { text: string; currency: Currency | null } {
  if (mode === 'orig' && m.amountOriginalMinor != null) {
    const cur = m.currencyOriginal ?? 'CAD'
    return { text: `${formatMinor(m.amountOriginalMinor, cur)}${cur === 'USD' ? ' USD' : ''}`, currency: cur }
  }
  return { text: formatMinor(m.amountCadMinor), currency: m.amountCadMinor == null ? null : 'CAD' }
}

export function moneyExportValue(m: Money, mode: 'cad' | 'orig'): number | null {
  const minor = mode === 'orig' ? m.amountOriginalMinor : m.amountCadMinor
  return minor == null ? null : minor / 100
}

/** Always ISO YYYY-MM-DD in grids: unambiguous, which matters given day/month flips in the source sheets. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function parseIsoDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y!, (m ?? 1) - 1, d ?? 1)
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((parseIsoDate(toIso).getTime() - parseIsoDate(fromIso).getTime()) / 86_400_000)
}

const monthFmt = new Intl.DateTimeFormat('en-CA', { month: 'short', year: '2-digit' })
export function monthLabel(ym: string): string {
  return monthFmt.format(parseIsoDate(`${ym}-01`))
}

const dec1 = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 1 })
const dec2 = new Intl.NumberFormat('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const formatKm = (km: number | null | undefined) => (km == null ? '—' : `${int.format(Math.round(km))} km`)
export const formatMiles = (mi: number | null | undefined) => (mi == null ? '—' : `${int.format(Math.round(mi))} mi`)
export const formatLitres = (l: number | null | undefined) => (l == null ? '—' : `${dec1.format(l)} L`)
export const formatKmPerLitre = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : `${dec2.format(v)} km/L`)

/** Money per mile, from integer minor units: "$2.43/mi". */
export function formatPerMile(minorPerMile: number | null | undefined): string {
  return minorPerMile == null || !Number.isFinite(minorPerMile) ? '—' : `${formatMinor(Math.round(minorPerMile))}/mi`
}
