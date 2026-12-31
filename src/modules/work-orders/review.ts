import type { ReviewSection } from '../types'

/**
 * Field order follows the paper work order, so the eye moves top-to-bottom on both sides of the review screen. Only what
 * the shop works with: no number, invoice, amount, currency, odometer or safety due; the cost comes from
 * the linked POs.
 */
export const workOrderReviewLayout: ReviewSection[] = [
  {
    title: 'Header',
    fields: [
      { key: 'openedOn', label: 'Date', kind: 'date' },
      { key: 'units', label: 'Trucks / Trailer', kind: 'units', wide: true },
    ],
  },
  {
    title: 'Work done',
    fields: [
      { key: 'repairsText', label: 'Repairs done', kind: 'longtext', wide: true },
      { key: 'partsUsed', label: 'Parts used (part numbers)', kind: 'longtext', wide: true },
      { key: 'performedByText', label: 'By', kind: 'vendor' },
    ],
  },
]
