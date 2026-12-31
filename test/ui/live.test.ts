import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { applyChanges, keysForTopics } from '~/lib/live'

function seeded() {
  const qc = new QueryClient()
  for (const key of [['documents', 'queue'], ['attention', {}], ['work-orders', {}], ['fleet-live'], ['vendors'], ['fx']]) qc.setQueryData(key, [])
  return qc
}
const invalidated = (qc: QueryClient) =>
  qc
    .getQueryCache()
    .getAll()
    .filter((q) => q.state.isInvalidated)
    .map((q) => q.queryKey[0])
    .sort()

describe('live updates', () => {
  it('refreshes only the panels tied to a topic', async () => {
    const qc = seeded()
    await applyChanges(qc, { cursor: 5, topics: ['documents'] })
    expect(invalidated(qc)).toEqual(['attention', 'documents'])
  })

  it('a Samsara snapshot touches only live data', async () => {
    const qc = seeded()
    await applyChanges(qc, { cursor: 6, topics: ['live'] })
    expect(invalidated(qc)).toEqual(['fleet-live'])
  })

  it('nothing changed → nothing refreshed; unknown topics are ignored', async () => {
    const qc = seeded()
    await applyChanges(qc, { cursor: 7, topics: [] })
    await applyChanges(qc, { cursor: 8, topics: ['something_new'] })
    expect(invalidated(qc)).toEqual([])
  })

  it('resync refreshes everything', async () => {
    const qc = seeded()
    await applyChanges(qc, { cursor: 9, topics: [], resync: true })
    expect(invalidated(qc)).toHaveLength(6)
  })

  it('dedupes keys across topics', () => {
    expect(keysForTopics(['work_orders', 'flags']).filter((k) => k === 'attention')).toHaveLength(1)
  })
})
