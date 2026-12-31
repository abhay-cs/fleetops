import type { FieldKind } from '@shared/types'

export interface ReviewFieldDef {
  key: string
  label: string
  kind: FieldKind
  options?: string[]
  /** Wide fields span both columns of the review form. */
  wide?: boolean
}

export interface ReviewSection {
  title: string
  fields: ReviewFieldDef[]
}

export type { MetricDef, MetricUnit } from '@shared/metrics'
