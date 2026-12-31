import { describe, expect, it } from 'vitest'
import { stripDefaultGlobals } from '~/lib/filters'

describe('global filter URL', () => {
  const run = (next: Record<string, unknown>) => stripDefaultGlobals({ search: {}, next: () => next })

  it('drops cleared filters so "All" / "CAD" / no unit leave a clean URL', () => {
    expect(run({ kind: 'all', cur: 'cad', unit: '', from: '', to: '', status: 'approved' })).toEqual({ status: 'approved' })
  })
  it('keeps real choices', () => {
    expect(run({ kind: 'trailer', cur: 'orig', unit: 'u1', from: '2026-01-01' })).toEqual({ kind: 'trailer', cur: 'orig', unit: 'u1', from: '2026-01-01' })
  })
})
