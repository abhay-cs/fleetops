import { Link } from '@tanstack/react-router'
import { Container, Truck } from 'lucide-react'
import type { UnitRef } from '@shared/types'
import { cn } from '~/lib/utils'

export function UnitIcon({ kind, className }: { kind: UnitRef['kind']; className?: string }) {
  const Icon = kind === 'truck' ? Truck : Container
  return <Icon className={cn('size-3.5 shrink-0 text-fg-3', className)} aria-label={kind} />
}

/** A unit reference that links to its profile. */
export function UnitChip({ unit, link = true, className }: { unit: UnitRef; link?: boolean; className?: string }) {
  const body = (
    <>
      <UnitIcon kind={unit.kind} />
      <span className="num text-[12.5px] font-medium">{unit.unitNumber}</span>
    </>
  )
  const cls = cn('inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-px', className)
  if (!link) return <span className={cls}>{body}</span>
  return (
    <Link
      to="/units/$unitId"
      params={{ unitId: unit.id }}
      className={cn(cls, 'hover:border-accent hover:text-accent')}
      onClick={(e) => e.stopPropagation()}
    >
      {body}
    </Link>
  )
}
