// The order as a flow (the Flow view): the order box, then places joined by trip boxes, left to right. Click a box to edit
// it in the same panel as the List view, + on a line adds a trip there, × removes one; boxes drag by their title and
// "Tidy up" lines them up again. Positions are only for this screen; nothing about the order depends on them.
import { Plus, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { formatInt, formatMinor } from '@shared/format'
import { plannedMiles } from '@shared/tripLink'
import type { Location, OrderDetail, OrderTrip } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { cn } from '~/lib/utils'

type Item = { key: string; kind: 'order' } | { key: string; kind: 'place'; place: Location; role: 'pickup' | 'stop' | 'delivery'; gapBefore: boolean; deadMiles?: number } | { key: string; kind: 'trip'; trip: OrderTrip }

function itemsOf(o: OrderDetail): Item[] {
  const out: Item[] = [{ key: 'order', kind: 'order' }]
  const role = (l: Location): 'pickup' | 'stop' | 'delivery' => (l.id === o.origin.id ? 'pickup' : l.id === o.destination.id ? 'delivery' : 'stop')
  if (!o.trips.length) {
    out.push({ key: 'p:start', kind: 'place', place: o.origin, role: 'pickup', gapBefore: false }, { key: 'p:end', kind: 'place', place: o.destination, role: 'delivery', gapBefore: true })
    return out
  }
  o.trips.forEach((t, i) => {
    const prev = o.trips[i - 1]
    if (!prev || prev.dispatch.destination.id !== t.dispatch.origin.id) out.push({ key: `p:${i}:from`, kind: 'place', place: t.dispatch.origin, role: role(t.dispatch.origin), gapBefore: !!prev, deadMiles: prev && t.dispatch.deadMiles?.prev?.id === prev.dispatch.id ? t.dispatch.deadMiles.miles : undefined })
    out.push({ key: `t:${t.dispatch.id}`, kind: 'trip', trip: t })
    out.push({ key: `p:${i}:to`, kind: 'place', place: t.dispatch.destination, role: role(t.dispatch.destination), gapBefore: false })
  })
  return out
}

const GAP = 56
const CY = 200

export function OrderFlow({ order, selected, onSelect, onSelectOrder, onAddAfter, onAddEnd, onRemove }: { order: OrderDetail; selected: string | null; onSelect: (dispatchId: string) => void; onSelectOrder: () => void; onAddAfter: (dispatchId: string | null) => void; onAddEnd: () => void; onRemove: (dispatchId: string) => void }) {
  const items = itemsOf(order)
  const refs = useRef(new Map<string, HTMLDivElement>())
  const [moved, setMoved] = useState<Record<string, { x: number; y: number }>>({})
  const [layout, setLayout] = useState<{ boxes: Record<string, { x: number; y: number; w: number; h: number }>; width: number; height: number }>({ boxes: {}, width: 800, height: 420 })
  const drag = useRef<{ key: string; sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null)

  // Lay the boxes out left to right on one line (dragged ones keep their spot), then draw the lines between them.
  useLayoutEffect(() => {
    let x = 24
    const boxes: typeof layout.boxes = {}
    items.forEach((it, i) => {
      const el = refs.current.get(it.key)
      const w = el?.offsetWidth ?? 200
      const h = el?.offsetHeight ?? 80
      if (i > 0) x += it.kind === 'place' && it.gapBefore ? 110 : GAP
      const p = moved[it.key] ?? { x, y: CY - h / 2 }
      boxes[it.key] = { x: p.x, y: p.y, w, h }
      x += w
    })
    const all = Object.values(boxes)
    const width = Math.max(x + 60, ...all.map((b) => b.x + b.w + 40))
    const height = Math.max(420, ...all.map((b) => b.y + b.h + 40))
    setLayout((prev) => (JSON.stringify(prev) === JSON.stringify({ boxes, width, height }) ? prev : { boxes, width, height }))
  })

  const onPointerDown = (key: string) => (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    const b = layout.boxes[key]
    if (!b) return
    drag.current = { key, sx: e.clientX, sy: e.clientY, x: b.x, y: b.y, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: ReactPointerEvent) => {
    const g = drag.current
    if (!g) return
    const dx = e.clientX - g.sx
    const dy = e.clientY - g.sy
    if (!g.moved && Math.abs(dx) + Math.abs(dy) < 5) return
    g.moved = true
    setMoved((m) => ({ ...m, [g.key]: { x: Math.max(0, g.x + dx), y: Math.max(48, g.y + dy) } }))
  }
  const onPointerUp = () => {
    const g = drag.current
    drag.current = null
    return g?.moved ?? false
  }

  // Lines and their + buttons
  const lines: { d: string; mx: number; my: number; gap: boolean; dead: number | null; addAfter: string | null | undefined }[] = []
  for (let i = 0; i < items.length - 1; i++) {
    const a = layout.boxes[items[i]!.key]
    const b = layout.boxes[items[i + 1]!.key]
    if (!a || !b) continue
    const x1 = a.x + a.w
    const y1 = a.y + a.h / 2
    const x2 = b.x
    const y2 = b.y + b.h / 2
    const dx = Math.max(30, (x2 - x1) / 2)
    const next = items[i + 1]!
    const cur = items[i]!
    // + adds a trip after the trip this line leaves from (or before the first trip, from the pickup).
    const addAfter = cur.kind === 'trip' ? cur.trip.dispatch.id : next.kind === 'trip' ? order.trips[order.trips.indexOf(next.trip) - 1]?.dispatch.id : cur.kind === 'place' && next.kind === 'place' ? (order.trips.at(-1)?.dispatch.id ?? null) : undefined
    lines.push({ d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2, gap: next.kind === 'place' && next.gapBefore, dead: (next.kind === 'place' && next.deadMiles) || null, addAfter: cur.kind === 'order' ? undefined : addAfter })
  }

  const box = (it: Item, children: ReactNode, className: string, onClick?: () => void) => {
    const b = layout.boxes[it.key]
    return (
      <div
        key={it.key}
        ref={(el) => {
          if (el) refs.current.set(it.key, el)
          else refs.current.delete(it.key)
        }}
        className={cn('absolute cursor-pointer touch-none rounded-panel border border-line-strong bg-surface shadow-sm select-none hover:border-fg-3', className)}
        style={{ left: b?.x ?? -9999, top: b?.y ?? 0 }}
        onPointerDown={onPointerDown(it.key)}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          if (!onPointerUp()) onClick?.()
        }}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        onKeyDown={(e) => onClick && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick())}
      >
        {children}
        <span aria-hidden className="absolute top-1/2 -left-1.5 size-2.5 -translate-y-1/2 rounded-full border-2 border-line-strong bg-surface" />
        <span aria-hidden className="absolute top-1/2 -right-1.5 size-2.5 -translate-y-1/2 rounded-full border-2 border-line-strong bg-surface" />
      </div>
    )
  }

  return (
    <div className="relative overflow-auto rounded-panel border border-line bg-muted" style={{ backgroundImage: 'radial-gradient(var(--color-line-strong) 1px, transparent 1px)', backgroundSize: '20px 20px' }}>
      <div className="sticky top-0 left-0 z-10 flex flex-wrap gap-2 p-2.5">
        <Button type="button" size="sm" variant="secondary" onClick={() => setMoved({})}>
          Tidy up
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onAddEnd}>
          <Plus className="size-4" /> Add trip at the end
        </Button>
      </div>
      <div className="relative" style={{ width: layout.width, height: layout.height }}>
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={layout.width} height={layout.height} aria-hidden>
          {lines.map((l, i) => (
            <path key={i} d={l.d} fill="none" strokeWidth={2} className={l.gap && !l.dead ? 'stroke-error' : 'stroke-line-strong'} strokeDasharray={l.gap ? '6 5' : undefined} />
          ))}
        </svg>
        {lines.map((l, i) =>
          l.gap ? (
            <span key={`g${i}`} className={cn('absolute -translate-x-1/2 -translate-y-[calc(100%+8px)] rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap', l.dead ? 'border border-dashed border-line-strong bg-surface text-fg-2' : 'bg-error-bg text-error')} style={{ left: l.mx, top: l.my }}>
              {l.dead ? `Dead miles: ${formatInt(l.dead)} mi` : 'Gap: nothing planned here'}
            </span>
          ) : null,
        )}
        {lines.map((l, i) =>
          l.addAfter !== undefined ? (
            <button
              key={`a${i}`}
              type="button"
              title="Add a trip here"
              aria-label="Add a trip here"
              className="absolute z-[3] grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-line-strong bg-surface text-fg-2 hover:border-accent hover:bg-accent hover:text-on-accent"
              style={{ left: l.mx, top: l.my }}
              onClick={() => onAddAfter(l.addAfter ?? null)}
            >
              <Plus className="size-3.5" />
            </button>
          ) : null,
        )}

        {items.map((it) => {
          if (it.kind === 'order')
            return box(
              it,
              <div className="w-56">
                <div className="flex items-center gap-2 rounded-t-panel border-b border-line-subtle bg-accent-subtle px-3 py-2">
                  <b className="num text-[13.5px]">Order {order.number ?? '—'}</b>
                </div>
                <div className="grid gap-0.5 px-3 py-2 text-[12px]">
                  {order.customers.map((c) => (
                    <div key={c.id} className="flex justify-between gap-2">
                      <span className="truncate">{c.customer.name}</span>
                      <span className="num">{formatMinor(c.rate.amountOriginalMinor, c.rate.currencyOriginal ?? 'CAD')}</span>
                    </div>
                  ))}
                  <div className="mt-0.5 flex justify-between gap-2 border-t border-line-subtle pt-1 font-semibold">
                    <span>Price</span>
                    <span className="num">{formatMinor(order.money.priceCadMinor)}</span>
                  </div>
                </div>
              </div>,
              '',
              onSelectOrder,
            )
          if (it.kind === 'place')
            return box(
              it,
              <div className="flex w-44 items-center gap-2 px-3 py-2">
                <span className={cn('grid size-5 shrink-0 place-items-center rounded-full text-[10.5px] font-semibold', it.role === 'pickup' ? 'bg-info-bg text-info' : it.role === 'delivery' ? 'bg-approved-bg text-approved' : 'rounded-md bg-muted text-fg-2')}>{it.role === 'pickup' ? 'A' : it.role === 'delivery' ? 'B' : 'Y'}</span>
                <span className="min-w-0 text-[12.5px] leading-tight font-medium">
                  {it.place.city}, {it.place.region}
                  <small className="block truncate font-normal text-fg-3">{it.place.label ?? (it.role === 'stop' ? 'Stop' : it.role === 'pickup' ? 'Pickup' : 'Delivery')}</small>
                </span>
              </div>,
              '!rounded-full',
            )
          const t = it.trip
          const d = t.dispatch
          return box(
            it,
            <div className="w-60">
              <div className="flex items-center gap-2 border-b border-line-subtle px-3 py-2">
                <b className="num text-[13px]">Trip {d.number}</b>
                <span className={cn('rounded-full px-1.5 py-px text-[10.5px] font-medium', d.actual ? 'bg-approved-bg text-approved' : 'bg-review-bg text-review')}>{d.actual ? 'Sheet in' : 'Planned'}</span>
                <button
                  type="button"
                  className="ml-auto grid size-6 place-items-center rounded-control text-fg-3 hover:bg-error-bg hover:text-error"
                  aria-label={`Remove trip ${d.number}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemove(d.id)
                  }}
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <p className="px-3 pt-2 text-[12px] text-fg-2">
                {d.unit?.unitNumber ?? '—'} · {d.driver?.name ?? 'no driver'}
                {t.ownerOperator ? ' · owner-op' : ''} · <span className="num">{formatInt(plannedMiles(d.plannedKm))} mi</span>
              </p>
              <div className="grid gap-0.5 px-3 pt-1.5 pb-2 text-[12px]">
                <Row k="Earns" v={(t.shareCadMinor ?? 0) + t.extraMoneyCadMinor} />
                <Row k="Driver pay" v={t.driverPayCadMinor == null ? null : -t.driverPayCadMinor} />
                <Row k={`Fuel${t.fuelSource === 'estimate' ? ' (est.)' : t.fuelSource === 'card' ? ' (card)' : ''}`} v={-t.fuelCadMinor} />
                {t.tollsOtherCadMinor + t.chargesCadMinor > 0 && <Row k="Other costs" v={-(t.tollsOtherCadMinor + t.chargesCadMinor)} />}
                {t.deadMilesCadMinor > 0 && <Row k={d.deadMiles?.miles ? `Dead miles (${formatInt(d.deadMiles.miles)} mi)` : 'Dead miles'} v={-t.deadMilesCadMinor} />}
                <div className="mt-0.5 flex justify-between border-t border-line-subtle pt-1 font-semibold">
                  <span>Margin</span>
                  <span className={cn('num', (t.marginCadMinor ?? 0) < 0 ? 'text-error' : 'text-approved')}>{formatMinor(t.marginCadMinor)}</span>
                </div>
              </div>
            </div>,
            selected === d.id ? 'border-accent ring-3 ring-accent-subtle' : '',
            () => onSelect(d.id),
          )
        })}
      </div>
    </div>
  )
}

function Row({ k, v }: { k: string; v: number | null }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-fg-2">{k}</span>
      <span className="num">{v == null ? 'not set' : formatMinor(v)}</span>
    </div>
  )
}
