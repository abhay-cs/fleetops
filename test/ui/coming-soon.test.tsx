import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComingSoon } from '~/components/ops/ComingSoon'
import { formatMetric } from '~/components/ops/KpiCard'
import { isComingSoon } from '~/lib/comingSoon'
import { metrics } from '~/modules/metrics'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('coming soon', () => {
  it('covers the screens whose Worker routes are not built yet', () => {
    expect(isComingSoon('vendorMerge')).toBe(true)
    expect(isComingSoon('fleetCharts')).toBe(true)
    expect(isComingSoon('fleetMonthly')).toBe(false)
  })

  it('says so plainly, without calling it an error', () => {
    render(<ComingSoon>Suggested vendor merges are not ready yet.</ComingSoon>)
    expect(screen.getByText('Coming soon')).toBeTruthy()
    expect(screen.getByText('Suggested vendor merges are not ready yet.')).toBeTruthy()
    expect(screen.queryByText(/isn't connected/i)).toBeNull()
  })
})

describe('metric definitions', () => {
  it('have one id each and say which records they read', () => {
    const all = Object.values(metrics)
    expect(new Set(all.map((m) => m.id)).size).toBe(all.length)
    for (const m of all) expect(m.records.length).toBeGreaterThan(0)
  })

  it('show a dash for a number that does not exist yet', () => {
    expect(formatMetric(metrics.earnings, null)).toBe('—')
  })
})
