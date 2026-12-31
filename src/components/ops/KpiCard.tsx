import { Link } from '@tanstack/react-router'
import { ArrowRight, HelpCircle, TrendingDown, TrendingUp } from 'lucide-react'
import { formatCadCompact, formatInt, formatMinor } from '@shared/format'
import type { MetricValue } from '@shared/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/components/popover/popover'
import type { MetricDef } from '~/modules/types'
import { cn } from '~/lib/utils'
import { KpiSkeleton } from './Loading'
import { MiniTrend } from './MiniTrend'

export function formatMetric(def: Pick<MetricDef, 'unit'>, v: number | null, compact = false): string {
  if (v == null) return '—'
  switch (def.unit) {
    case 'cad':
      // KPIs round to whole dollars; grids keep the cents
      return compact ? formatCadCompact(v) : formatMinor(Math.round(v / 100) * 100).replace(/\.00$/, '')
    case 'percent':
      return `${Math.round(v * 100)}%`
    case 'km_per_l':
      return `${v.toFixed(2)} km/L`
    case 'cad_per_mile':
      return `${formatMinor(Math.round(v))}/mi`
    default:
      return formatInt(v)
  }
}

/** The "explain this number" popover: formula, sources and the approved-only rule, straight from the metric definition. */
export function ExplainPopover({ def, value }: { def: MetricDef; value?: MetricValue }) {
  return (
    <Popover>
      <PopoverTrigger aria-label={`How is ${def.label} calculated?`} className="rounded-full p-0.5 text-fg-3 hover:bg-muted hover:text-fg">
        <HelpCircle className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] space-y-3 p-4 text-sm">
        <div>
          <p className="text-xs font-semibold tracking-wide text-fg-3 uppercase">How it's calculated</p>
          <p className="mt-1 leading-snug text-fg">{def.formula}</p>
        </div>
        <div>
          <p className="text-xs font-semibold tracking-wide text-fg-3 uppercase">Reads</p>
          <p className="mt-1 flex flex-wrap gap-1">
            {def.sources.map((s) => (
              <code key={s} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{s}</code>
            ))}
          </p>
        </div>
        {value && (
          <p className="rounded-md bg-approved-bg px-2 py-1.5 text-xs text-approved">
            Approved data only · {value.excludedRows.toLocaleString()} draft or unreviewed rows excluded
          </p>
        )}
        <details className="text-xs">
          <summary className="cursor-pointer text-fg-2">SQL</summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[10.5px] leading-snug whitespace-pre-wrap">{def.sql}</pre>
        </details>
      </PopoverContent>
    </Popover>
  )
}

export function KpiCard({ def, value, loading }: { def: MetricDef; value?: MetricValue; loading?: boolean }) {
  const v = value?.value ?? null
  const prev = value?.previous ?? null
  const delta = v != null && prev ? (v - prev) / prev : null
  const up = delta != null && delta > 0
  const good = delta == null || def.goodDirection === 'neutral' ? null : (def.goodDirection === 'up') === up
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-panel border border-line bg-surface p-4" aria-busy={loading || undefined}>
      <header className="flex items-center gap-1">
        <h3 className="text-[13px] font-medium text-fg-2">{def.label}</h3>
        <ExplainPopover def={def} value={value} />
        <Link
          to={def.drill.to}
          search={def.drill.search as never}
          className="ml-auto inline-flex items-center gap-0.5 rounded px-1 text-xs text-fg-3 hover:text-accent"
          aria-label={`Show rows behind ${def.label}`}
        >
          Rows <ArrowRight className="size-3" />
        </Link>
      </header>
      {loading || !value ? (
        <div className="fleet-loading" role="status" aria-label={`Loading ${def.label}`}>
          <KpiSkeleton />
        </div>
      ) : (
        <div className="fleet-reveal flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="num truncate text-2xl font-semibold tracking-tight text-fg">{formatMetric(def, v)}</p>
            <p className={cn('mt-0.5 inline-flex items-center gap-1 text-xs', good == null ? 'text-fg-3' : good ? 'text-approved' : 'text-error')}>
              {delta != null ? (
                <>
                  {up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
                  {up ? '+' : ''}
                  {Math.round(delta * 100)}% vs previous period
                </>
              ) : (
                (value.note ?? 'No previous period')
              )}
            </p>
          </div>
          <div className="shrink-0 pb-1">
            <MiniTrend data={value.trend} label={`${def.label} trend, last 6 months: ${value.trend.map((t) => formatMetric(def, t, true)).join(', ')}`} />
          </div>
        </div>
      )}
    </section>
  )
}
