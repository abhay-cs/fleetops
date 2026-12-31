import { Sparkles } from 'lucide-react'
import { useId, useMemo } from 'react'
import type { DataFlag, ReviewField as Field, Unit } from '@shared/types'
import { ConfidenceMark, LOW_CONFIDENCE } from '~/components/ops/ConfidenceMark'
import { FlagChip } from '~/components/ops/FlagChip'
import { UnitIcon } from '~/components/ops/UnitChip'
import { cn } from '~/lib/utils'

export const inputCls =
  'h-9 w-full rounded-control border bg-surface px-2.5 text-[13.5px] text-fg outline-none transition-shadow placeholder:text-fg-3 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-subtle)]'

export function ReviewField({
  field,
  value,
  onChange,
  flags,
  error,
  units,
  vendors,
  wide,
}: {
  field: Field
  value: string
  onChange: (v: string) => void
  flags: DataFlag[]
  error?: string
  units?: Unit[]
  vendors?: string[]
  wide?: boolean
}) {
  const id = useId()
  const low = field.confidence != null && field.confidence < LOW_CONFIDENCE
  const edited = field.extracted != null && value !== (field.extracted ?? '') && value !== field.value
  const changedFromExtraction = field.extracted != null && value.trim() !== field.extracted.trim()
  const hasError = !!error || flags.some((f) => f.severity === 'error')

  const border = hasError ? 'border-error' : low ? 'border-review' : 'border-line'
  let control
  switch (field.kind) {
    case 'longtext':
      control = <textarea id={id} rows={2} className={cn(inputCls, 'h-auto min-h-16 py-2', border)} value={value} onChange={(e) => onChange(e.target.value)} />
      break
    case 'select':
      control = (
        <select id={id} className={cn(inputCls, border)} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {field.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )
      break
    case 'date':
      control = <input id={id} type="date" required={field.key === 'openedOn'} className={cn(inputCls, 'num', border)} value={value} onChange={(e) => onChange(e.target.value)} />
      break
    case 'money':
    case 'number':
      control = <input id={id} inputMode={field.kind === 'money' ? 'decimal' : 'numeric'} className={cn(inputCls, 'num text-right', border)} value={value} onChange={(e) => onChange(e.target.value)} />
      break
    default:
      control = (
        <input
          id={id}
          className={cn(inputCls, (field.key.toLowerCase().includes('number') || field.kind === 'units') && 'num', border)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          list={field.kind === 'vendor' ? `${id}-vendors` : undefined}
          autoComplete="off"
        />
      )
  }

  return (
    <div className={cn('min-w-0 space-y-1', wide && 'sm:col-span-2')}>
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="text-[12px] font-medium text-fg-2">
          {field.label}
        </label>
        <ConfidenceMark confidence={field.confidence} className="ml-auto" />
      </div>
      {control}
      {field.kind === 'vendor' && vendors && (
        <datalist id={`${id}-vendors`}>
          {vendors.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      )}
      {field.kind === 'units' && units && <UnitResolver text={value} units={units} onChange={onChange} />}
      {(changedFromExtraction || low) && field.extracted != null && (
        <p className={cn('flex items-center gap-1 text-[11px]', edited ? 'text-accent' : 'text-fg-3')}>
          <Sparkles className="size-3" aria-hidden />
          Model read: <span className="num truncate">“{field.extracted || 'blank'}”</span>
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11.5px] text-error">
          {error}
        </p>
      )}
      {flags.map((f) => (
        <div key={f.id} className="space-y-0.5">
          <FlagChip rule={f.rule} severity={f.severity} />
          {f.detail && <p className="text-[11.5px] leading-snug text-fg-2">{f.detail}</p>}
        </div>
      ))}
    </div>
  )
}

/**
 * Multi-unit cells like "7021,23,19" are never split automatically. Each token shows the units it could mean;
 * the reviewer clicks to confirm. The confirmed list becomes the field value.
 */
function UnitResolver({ text, units, onChange }: { text: string; units: Unit[]; onChange: (v: string) => void }) {
  const tokens = useMemo(() => text.split(/[,\s/]+/).map((t) => t.trim()).filter(Boolean), [text])
  const active = units.filter((u) => u.status === 'active')
  const exact = (t: string) => active.find((u) => u.unitNumber.toLowerCase() === t.toLowerCase())
  if (tokens.length <= 1 && (tokens.length === 0 || exact(tokens[0]!))) return null

  let prefix = ''
  const rows = tokens.map((t) => {
    const hit = exact(t)
    if (hit && /^\d{4}$/.test(hit.unitNumber)) prefix = hit.unitNumber.slice(0, 2)
    const candidates = hit ? [hit] : active.filter((u) => u.unitNumber.endsWith(t) && (!prefix || u.unitNumber.startsWith(prefix) || !/^\d+$/.test(t))).slice(0, 4)
    return { token: t, hit, candidates }
  })

  const replaceToken = (i: number, unitNumber: string) => onChange(tokens.map((t, j) => (j === i ? unitNumber : t)).join(', '))

  return (
    <div className="space-y-1.5 rounded-lg border border-review/40 bg-review-bg/50 p-2">
      <p className="text-[11.5px] font-medium text-review">Several units written. Confirm each one:</p>
      {rows.map((r, i) => (
        <div key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="num w-12 text-fg-2">“{r.token}”</span>
          <span className="text-fg-3">→</span>
          {r.hit ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-approved/40 bg-approved-bg px-1.5 py-0.5 text-approved">
              <UnitIcon kind={r.hit.kind} className="text-approved" />
              <span className="num">{r.hit.unitNumber}</span> ✓
            </span>
          ) : r.candidates.length ? (
            r.candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => replaceToken(i, c.unitNumber)}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 hover:border-accent hover:text-accent"
              >
                <UnitIcon kind={c.kind} />
                <span className="num">{c.unitNumber}</span>
              </button>
            ))
          ) : (
            <span className="text-error">no unit matches</span>
          )}
        </div>
      ))}
    </div>
  )
}
