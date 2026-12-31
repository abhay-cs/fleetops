import type { ReviewSection } from '../types'

export const PO_CATEGORIES = ['parts', 'tires', 'repair', 'reefer service', 'shop supply', 'services'] as const
export const PAYMENT_METHODS = ['visa', 'td visa', 'rbc visa', 'amex', 'efs', 'etransfer', 'interac', 'account', 'money code', 't-check', 'bvd', 'driver', 'cheque'] as const

export const purchaseOrderReviewLayout: ReviewSection[] = [
  {
    title: 'Header',
    fields: [
      { key: 'poNumber', label: 'PO #', kind: 'text' },
      { key: 'poDate', label: 'Date', kind: 'date' },
      { key: 'unit', label: 'Unit', kind: 'units' },
      { key: 'vendor', label: 'Supplier', kind: 'vendor' },
    ],
  },
  {
    title: 'What was bought',
    fields: [
      { key: 'category', label: 'Category', kind: 'select', options: [...PO_CATEGORIES] },
      { key: 'invoiceNumber', label: 'Invoice #', kind: 'text' },
      { key: 'description', label: 'Description', kind: 'longtext', wide: true },
    ],
  },
  {
    title: 'Payment',
    fields: [
      { key: 'amount', label: 'Amount', kind: 'money' },
      { key: 'currency', label: 'Currency', kind: 'select', options: ['CAD', 'USD'] },
      { key: 'paymentMethod', label: 'Method', kind: 'select', options: [...PAYMENT_METHODS] },
      { key: 'paymentStatus', label: 'Payment status', kind: 'select', options: ['unknown', 'due', 'paid'] },
    ],
  },
]
