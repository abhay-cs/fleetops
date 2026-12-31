// Unit page header: number, status and actions, then one facts card (the unit list's fields) with live Samsara status
// for trucks along its bottom edge. Numbers use the body font with even-width digits, never the mono font.
import { Link } from '@tanstack/react-router'
import { AlertTriangle, ArrowLeft, MapPin } from 'lucide-react'
import type { ReactNode } from 'react'
import { daysBetween, formatInt, isoDate } from '@shared/format'
import type { UnitLive, UnitProfile } from '@shared/types'
import { Badge } from '@/registry/components/badge/badge'
import { ApprovedOnlyNote } from '~/components/ops/Page'
import { ago } from '~/components/domain/UnitTelematics'
import { UnitEditActions, UnitStatusAction } from '~/components/domain/UnitStatus'
import { OWNERSHIP, region, titleCase, vinNote } from '~/lib/unitDisplay'
import { cn } from '~/lib/utils'

function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="min-w-0 px-4 py-3 sm:px-[18px] sm:py-3.5" title={title}>
      <dt className="mb-1 text-xs text-fg-3">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 truncate text-sm font-medium whitespace-nowrap">{children}</dd>
    </div>
  )
}

const none = <span className="font-normal text-fg-3">—</span>

function SafetyDue({ date }: { date: string | null }) {
  if (!date) return none
  const days = daysBetween(isoDate(new Date()), date)
  if (days < 0) return <span className="tabular text-error">{date} · overdue</span>
  if (days <= 30) return <span className="tabular text-review">{date} · {days} days</span>
  return <span className="tabular">{date}</span>
}

function LiveRow({ live }: { live: UnitLive }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-line-subtle px-4 py-2.5 text-[13px] text-fg-2 sm:px-[18px]">
      {live.offline ? (
        <span className="inline-flex items-center gap-2 font-medium text-error">
          <span className="size-[7px] rounded-full bg-current" /> Offline · last seen {ago(live.observedAt)}
        </span>
      ) : (
        <span className="inline-flex items-center gap-2 font-medium text-approved">
          <span className="size-[7px] rounded-full bg-current shadow-[0_0_0_3px_color-mix(in_oklch,currentColor_22%,transparent)]" />
          {live.speedKph ? `Moving · ${Math.round(live.speedKph)} km/h` : live.engineState ? `Parked · engine ${live.engineState.toLowerCase()}` : 'Parked'}
        </span>
      )}
      {live.place && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <MapPin className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{live.place}</span>
        </span>
      )}
      {!live.offline && <span className="text-fg-3">{ago(live.observedAt)}</span>}
      {live.fuelPercent != null && (
        <span className="inline-flex items-center gap-2">
          Fuel
          <span className="h-1.5 w-[46px] overflow-hidden rounded-full bg-muted">
            <span className={cn('block h-full rounded-full', live.fuelPercent < 20 ? 'bg-review' : 'bg-fg-3')} style={{ width: `${Math.max(0, Math.min(100, live.fuelPercent))}%` }} />
          </span>
          <span className={cn('tabular', live.fuelPercent < 20 && 'text-review')}>{Math.round(live.fuelPercent)}%</span>
        </span>
      )}
      {live.odometerKm != null && <span className="tabular">{formatInt(live.odometerKm)} km</span>}
      {live.faultCodes.length > 0 && (
        <Badge
          size="sm"
          tone={live.faultLamp === 'stop' ? 'danger' : live.faultLamp === 'warning' ? 'warning' : 'neutral'}
          icon={<AlertTriangle className="size-3" />}
          className="sm:ml-auto"
          title={live.faultCodes.join(', ')}
        >
          {`${live.faultLamp === 'stop' ? 'Stop lamp' : live.faultLamp === 'warning' ? 'Warning lamp' : 'No dash lamp'} · ${live.faultCodes.length} fault code${live.faultCodes.length > 1 ? 's' : ''}`}
        </Badge>
      )}
    </div>
  )
}

export function UnitHeader({ p, live, excluded }: { p: UnitProfile; live?: UnitLive; excluded: number }) {
  const u = p.unit
  const truck = u.kind === 'truck'
  const retired = u.status !== 'active'
  const vin = vinNote(u)
  const model = [u.modelYear, titleCase(u.make)].filter(Boolean).join(' ')
  return (
    <>
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] text-fg-3">
        <Link to="/units" className="inline-flex items-center gap-1 hover:text-accent">
          <ArrowLeft className="size-3.5" aria-hidden /> Units
        </Link>
        <span aria-hidden>/</span>
        <Link to="/units" search={(prev) => ({ ...prev, kind: u.kind })} className="hover:text-accent">
          {truck ? 'Trucks' : 'Trailers'}
        </Link>
      </nav>

      <section className="flex flex-wrap items-start gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className={cn('tabular text-[28px] leading-tight font-bold tracking-[-.02em] sm:text-[30px]', retired && 'text-fg-3 line-through decoration-2')}>{u.unitNumber}</h1>
            <Badge tone={retired ? 'neutral' : 'success'} icon={<span className="size-[7px] rounded-full bg-current" />}>
              {u.status === 'active' ? 'Active' : u.status === 'sold' ? 'Sold' : 'Out of service'}
            </Badge>
            <ApprovedOnlyNote excluded={excluded} />
          </div>
          <p className="mt-1 text-[13px] text-fg-3">
            {truck ? 'Truck' : 'Trailer'}
            {u.unitType && <> · {titleCase(u.unitType)}</>}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <UnitEditActions p={p} />
          <UnitStatusAction p={p} />
        </div>
      </section>

      <section className="overflow-hidden rounded-panel border border-line bg-surface">
        <dl className="grid grid-cols-2 divide-line-subtle sm:grid-cols-3 lg:grid-cols-[.9fr_1.6fr_1.2fr_.9fr_.9fr_1.1fr] lg:divide-x [&>div]:border-line-subtle max-lg:[&>div]:border-b">
          <Fact label="Plate">
            {u.plate ? <span className="tabular">{u.plate}</span> : none}
            {u.plate && region(u.province) && <span className="text-[12.5px] font-normal text-fg-3">{region(u.province)}</span>}
          </Fact>
          <Fact label="VIN" title={vin ?? undefined}>
            {u.vin ? (
              <>
                <span className={cn('truncate tracking-[.04em] [font-variant-numeric:tabular-nums_slashed-zero]', vin && 'text-review')}>{u.vin}</span>
                {vin && <AlertTriangle className="size-3.5 shrink-0 text-review" aria-label={vin} />}
              </>
            ) : (
              none
            )}
          </Fact>
          <Fact label="Model">{model || none}</Fact>
          <Fact label="Ownership">{u.ownership ? OWNERSHIP[u.ownership] : none}</Fact>
          {truck ? (
            <Fact label="Tank" title={u.tankSource === 'estimated' ? 'Looked up for this model; calibrates from Petro-Pass fills vs Samsara later' : undefined}>
              {u.tankLitres != null ? (
                <>
                  <span className="tabular">{formatInt(u.tankLitres)} L</span>
                  {u.tankSource === 'estimated' && <span className="text-[12.5px] font-normal text-fg-3">est.</span>}
                </>
              ) : (
                none
              )}
            </Fact>
          ) : (
            <Fact label="Type">{titleCase(u.unitType) ?? none}</Fact>
          )}
          <Fact label="Safety due">
            <SafetyDue date={u.safetyDue} />
          </Fact>
        </dl>
        {truck ? (
          live ? (
            <LiveRow live={live} />
          ) : (
            <p className="border-t border-line-subtle px-4 py-2.5 text-[13px] text-fg-3 sm:px-[18px]">Not linked to Samsara yet. Link it in Settings → Samsara.</p>
          )
        ) : (
          <p className="border-t border-line-subtle px-4 py-2.5 text-[13px] text-fg-3 sm:px-[18px]">Trailers aren't on Samsara. Costs follow the trailer on each trip's stops.</p>
        )}
      </section>
    </>
  )
}
