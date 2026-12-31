import { useMemo } from 'react'
import { isoDate, parseIsoDate } from '@shared/format'
import { Combobox } from '@/registry/components/combobox/combobox'
import { DateRangePicker, type DateRangePreset } from '@/registry/components/date-range-picker/date-range-picker'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { useGlobalFilters } from '~/lib/filters'
import { useUnitOptions } from '~/lib/queries'
import { cn } from '~/lib/utils'

const monthStart = (d: Date, back = 0) => new Date(d.getFullYear(), d.getMonth() - back, 1)
const monthEnd = (d: Date, back = 0) => new Date(d.getFullYear(), d.getMonth() - back + 1, 0)

// Month cadence: a manager thinks in months.
const PRESETS: DateRangePreset[] = [
  { label: 'This month', range: (t) => ({ start: monthStart(t), end: monthEnd(t) }) },
  { label: 'Last month', range: (t) => ({ start: monthStart(t, 1), end: monthEnd(t, 1) }) },
  { label: 'Last 3 months', range: (t) => ({ start: monthStart(t, 2), end: monthEnd(t) }) },
  { label: 'Last 6 months', range: (t) => ({ start: monthStart(t, 5), end: monthEnd(t) }) },
  { label: 'Year to date', range: (t) => ({ start: new Date(t.getFullYear(), 0, 1), end: monthEnd(t) }) },
  { label: 'Last 12 months', range: (t) => ({ start: monthStart(t, 11), end: monthEnd(t) }) },
]

export function DateRangeControl({ className }: { className?: string }) {
  const f = useGlobalFilters()
  const value = useMemo(() => ({ start: parseIsoDate(f.from), end: parseIsoDate(f.to) }), [f.from, f.to])
  return (
    <DateRangePicker
      className={className}
      label="Date range"
      value={value}
      presets={PRESETS}
      locale="en-CA"
      onChange={(r) => f.set({ from: isoDate(r.start), to: isoDate(r.end) })}
    />
  )
}

export function UnitFilter({ className }: { className?: string }) {
  const f = useGlobalFilters()
  const units = useUnitOptions()
  const options = useMemo(
    () => [
      { value: '', label: 'All units' },
      ...(units.data ?? [])
        .filter((u) => u.status === 'active' && (f.kind === 'all' || u.kind === f.kind))
        .map((u) => ({ value: u.id, label: u.unitNumber, keywords: [u.kind, u.unitType ?? '', u.plate ?? ''] })),
    ],
    [units.data, f.kind],
  )
  return (
    <div className={cn('w-40 [&_label]:sr-only', className)}>
      <Combobox label="Unit" options={options} value={f.unit ?? ''} placeholder="All units" emptyMessage="No unit with that number" onValueChange={(v) => f.set({ unit: v || undefined })} />
    </div>
  )
}

export function KindToggle() {
  const f = useGlobalFilters()
  return (
    <SegmentedControl
      label="Unit kind"
      value={f.kind}
      onValueChange={(v) => f.set({ kind: v === 'all' ? undefined : (v as 'truck' | 'trailer'), unit: undefined })}
      options={[
        { value: 'all', label: 'All' },
        { value: 'truck', label: 'Trucks' },
        { value: 'trailer', label: 'Trailers' },
      ]}
    />
  )
}

export function CurrencyToggle() {
  const f = useGlobalFilters()
  return (
    <SegmentedControl
      label="Amounts shown in"
      value={f.cur}
      onValueChange={(v) => f.set({ cur: v === 'cad' ? undefined : 'orig' })}
      options={[
        { value: 'cad', label: 'CAD' },
        { value: 'orig', label: 'Original' },
      ]}
    />
  )
}
