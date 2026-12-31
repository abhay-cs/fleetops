import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft, Building2, ChevronRight, Plus, SlidersHorizontal } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { formatInt } from '@shared/format'
import type { Customer, Dispatch, LaneSummary } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Drawer, DrawerContent } from '@/registry/components/drawer/drawer'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/components/popover/popover'
import { SearchField } from '@/registry/components/search-field/search-field'
import { Distance, LaneRatesPanel, laneLabel, PlanMap, toPlannedRoute } from '~/components/domain/DispatchContext'
import { inputCls } from '~/components/domain/ReviewField'
import { DispatchList, shortDay } from '~/components/domain/DispatchList'
import { useDispatchPalette } from '~/components/domain/useDispatchPalette'
import { DataGrid } from '~/components/ops/DataGrid'
import { isFailed, isWaiting, ListSkeleton, LoadFailed, Loading } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useGlobalFilters } from '~/lib/filters'
import { useCustomerLanes, useCustomers, useDispatches, useLaneHistory, useOrdersEnabled, useRoutePlan } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { dispatchColumns, laneColumns } from '~/modules/dispatch/columns'

const search = z.object({
  q: z.string().optional().catch(undefined),
  customer: z.string().optional().catch(undefined),
  lane: z.string().optional().catch(undefined),
  rmin: z.coerce.number().int().nonnegative().optional().catch(undefined),
  rmax: z.coerce.number().int().nonnegative().optional().catch(undefined),
  /** Home page: the full table instead of the short list. */
  all: z.coerce.boolean().optional().catch(undefined),
})

export const Route = createFileRoute('/dispatch/')({ validateSearch: search, component: DispatchHome })

const EMPTY_D: Dispatch[] = []
const EMPTY_L: LaneSummary[] = []
/** Header + footer of DataGrid, so a short lane list doesn't leave a tall empty box. */
const GRID_CHROME_PX = 84
/** The home page shows this many dispatches before "Show all". */
const SHORT_LIST = 10

function DispatchHome() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const ordersOn = useOrdersEnabled()
  const f = useGlobalFilters()
  const setSearch = (patch: Partial<z.infer<typeof search>>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })

  const customers = useCustomers()
  const customer = customers.data?.find((c) => c.id === s.customer) ?? null
  useDispatchPalette(customer)

  // Search box: focused on load, URL updated as you type.
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => searchRef.current?.focus(), [s.customer])

  const filter = { q: s.q, customer: s.customer, rmin: s.rmin, rmax: s.rmax }
  const dispatches = useDispatches(filter)
  const lanes = useCustomerLanes(s.customer)
  const openLane = (lanes.data ?? EMPTY_L).find((l) => l.key === s.lane) ?? null

  const matchingCustomers = useMemo(() => {
    const all = customers.data ?? []
    if (s.customer) return []
    const t = s.q?.trim().toLowerCase()
    return t ? all.filter((c) => c.name.toLowerCase().includes(t)) : all.slice(0, 6)
  }, [customers.data, s.q, s.customer])
  const [showFilters, setShowFilters] = useState(s.rmin != null || s.rmax != null)

  const columns = useMemo(() => dispatchColumns(f.cur, { showCustomer: !s.customer }), [f.cur, s.customer])
  const lanesCols = useMemo(() => laneColumns(), [])
  const rows = dispatches.data ?? EMPTY_D

  const newDispatch = ordersOn ? (
    <Button size="sm" onClick={() => void navigate({ to: '/orders/new' })}>
      <Plus className="size-4" /> New order
    </Button>
  ) : (
    <Button size="sm" onClick={() => void navigate({ to: '/dispatch/new', search: s.customer ? { customer: s.customer } : {} })}>
      <Plus className="size-4" /> New dispatch
    </Button>
  )

  if (!customer)
    return (
      <Page>
        <PageHeader
          title="Dispatch"
          description="Find a customer or a past trip, or start a new one."
          actions={
            ordersOn ? (
              <>
                <Button variant="secondary" onClick={() => void navigate({ to: '/orders' })}>
                  Orders
                </Button>
                <Button onClick={() => void navigate({ to: '/orders/new' })}>
                  <Plus className="size-4" /> New order
                </Button>
              </>
            ) : (
              <Button onClick={() => void navigate({ to: '/dispatch/new' })}>
                <Plus className="size-4" /> New dispatch
              </Button>
            )
          }
        />

        <div className="grid max-w-2xl gap-1.5">
          <div className="[&_input]:text-[15px] [&_label]:sr-only">
            <SearchField ref={searchRef} label="Search dispatch" placeholder="Search a customer, driver, truck or city" value={s.q ?? ''} onValueChange={(q) => setSearch({ q: q || undefined })} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-fg-3">
            <button type="button" className="inline-flex items-center gap-1 rounded text-fg-2 hover:text-accent" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
              <SlidersHorizontal className="size-3.5" aria-hidden /> {showFilters ? 'Fewer filters' : 'More filters'}
            </button>
            {showFilters && (
              <>
                <RateFilter rmin={s.rmin} rmax={s.rmax} onChange={(rmin, rmax) => setSearch({ rmin, rmax })} />
                <span>
                  Pickup dates {f.from} → {f.to} (change in the top bar)
                </span>
              </>
            )}
          </div>
        </div>

        {matchingCustomers.length > 0 && (
          <section aria-label={s.q ? 'Matching customers' : 'Recent customers'} className="grid gap-2">
            <h2 className="text-[13px] font-semibold text-fg">{s.q ? 'Customers' : 'Recent customers'}</h2>
            {/* Three on a phone, so the trips stay in view. */}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2 max-sm:[&>*:nth-child(n+4)]:hidden">
              {matchingCustomers.map((c) => (
                <CustomerCard key={c.id} customer={c} onOpen={() => setSearch({ customer: c.id, q: undefined, lane: undefined, all: undefined })} />
              ))}
            </div>
          </section>
        )}

        <section aria-label="Dispatches" className="grid gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-[13px] font-semibold text-fg">{s.q ? 'Matching dispatches' : 'Recent dispatches'}</h2>
            {s.all && (
              <button type="button" className="text-[12.5px] text-accent hover:underline" onClick={() => setSearch({ all: undefined })}>
                Back to the short list
              </button>
            )}
          </div>
          {isFailed(dispatches) ? (
            <LoadFailed query={dispatches} what="dispatches" className="rounded-panel border border-line bg-surface" />
          ) : isWaiting(dispatches) ? (
            <Loading label="Loading dispatches">
              <ListSkeleton rows={6} numbered={false} />
            </Loading>
          ) : rows.length === 0 ? (
            <EmptyState
              title={s.q ? 'Nothing found' : 'No dispatches yet'}
              description={s.q ? `No dispatch matches “${s.q}”. Try a customer, driver, truck or city.` : 'Start with New dispatch.'}
              action={newDispatch}
            />
          ) : s.all ? (
            <div className="flex h-[min(40rem,70vh)] flex-col">
              <DataGrid
                ariaLabel="Dispatches"
                exportName={`dispatch_all_${f.from}_${f.to}`}
                rows={rows}
                columns={columns}
                getRowId={(d) => d.id}
                onOpen={(d) => void navigate({ to: '/dispatch/$dispatchId', params: { dispatchId: d.id } })}
                openOnClick
              />
            </div>
          ) : (
            <>
              <DispatchList rows={rows.slice(0, SHORT_LIST)} />
              {rows.length > SHORT_LIST && (
                <button type="button" className="w-fit text-[13px] font-medium text-accent hover:underline" onClick={() => setSearch({ all: true })}>
                  Show all {formatInt(rows.length)} dispatches
                </button>
              )}
            </>
          )}
        </section>
      </Page>
    )

  return (
    <Page fill>
      <div className="flex flex-col gap-1.5">
        <Link to="/dispatch" search={{ q: undefined, customer: undefined, lane: undefined }} className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
          <ArrowLeft className="size-4" /> All customers
        </Link>
        <PageHeader
          title={customer.name}
          description="Lanes this customer has run in the date range. Click a lane for every trip and its rates."
          meta={
            <>
              <MetaChip>{formatInt(customer.tripCount)} {customer.tripCount === 1 ? 'dispatch' : 'dispatches'}</MetaChip>
              {customer.lastRunOn && <MetaChip>Last run {customer.lastRunOn}</MetaChip>}
              <MetaChip>Rates in {customer.defaultCurrency}</MetaChip>
            </>
          }
          actions={newDispatch}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-96 [&_label]:sr-only">
          <SearchField
            ref={searchRef}
            label="Search dispatch"
            placeholder={`Search dispatches for ${customer.name}…`}
            value={s.q ?? ''}
            onValueChange={(q) => setSearch({ q: q || undefined })}
          />
        </div>
        <RateFilter rmin={s.rmin} rmax={s.rmax} onChange={(rmin, rmax) => setSearch({ rmin, rmax })} />
        <span className="text-[12px] text-fg-3">
          Pickup {f.from} → {f.to} · change the range in the top bar
        </span>
      </div>

      <section className="flex min-h-0 flex-col gap-2" aria-label="Lanes">
        <h2 className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">Lanes</h2>
        {isFailed(lanes) ? (
          <LoadFailed query={lanes} what="lanes" className="rounded-panel border border-line bg-surface" />
        ) : lanes.data?.length === 0 ? (
          <p className="rounded-panel border border-line bg-surface px-4 py-3 text-[13px] text-fg-3">
            No lanes between these dates. Widen the date range in the top bar to see older trips.
          </p>
        ) : (
          <div className="flex flex-col" style={{ height: `min(22rem, ${GRID_CHROME_PX + Math.max(lanes.data?.length ?? 3, 3) * 32}px)` }}>
            <DataGrid
              ariaLabel={`${customer.name} lanes`}
              exportName={`lanes_${customer.name}_${f.from}_${f.to}`}
              rows={lanes.data ?? EMPTY_L}
              columns={lanesCols}
              getRowId={(l) => l.key}
              loading={isWaiting(lanes)}
              focusRowId={s.lane}
              onOpen={(l) => setSearch({ lane: l.key })}
              openOnClick
            />
          </div>
        )}
      </section>

      <section className="flex min-h-0 flex-1 flex-col gap-2" aria-label="Dispatches">
        <h2 className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">
          All dispatches <span className="font-normal tabular">· {formatInt(rows.length)}</span>
        </h2>
        {isFailed(dispatches) ? (
          <LoadFailed query={dispatches} what="dispatches" className="rounded-panel border border-line bg-surface" />
        ) : (
          <div className="flex min-h-64 flex-1 flex-col">
            <DataGrid
              ariaLabel="Dispatches"
              exportName={`dispatch_${customer.name}_${f.from}_${f.to}`}
              rows={rows}
              columns={columns}
              getRowId={(d) => d.id}
              loading={isWaiting(dispatches)}
              onOpen={(d) => void navigate({ to: '/dispatch/$dispatchId', params: { dispatchId: d.id } })}
              openOnClick
              empty={<EmptyState title="No dispatches" description={s.q ? `Nothing matches “${s.q}” in this date range.` : 'No dispatches in this date range yet.'} action={newDispatch} />}
            />
          </div>
        )}
      </section>

      <LaneDrawer lane={openLane} customer={customer} cur={f.cur} onClose={() => setSearch({ lane: undefined })} />
    </Page>
  )
}

function MetaChip({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex items-center rounded-full border border-line bg-surface px-2 py-0.5 text-[11.5px] text-fg-2">{children}</span>
}

function CustomerCard({ customer, onOpen }: { customer: Customer; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex items-center gap-3 rounded-panel border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-accent focus-visible:border-accent focus-visible:shadow-[0_0_0_3px_var(--accent-subtle)] focus-visible:outline-none"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-fg-2 group-hover:bg-accent-subtle group-hover:text-accent">
        <Building2 className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-fg">{customer.name}</span>
        <span className="block truncate text-[11.5px] text-fg-3">
          {formatInt(customer.tripCount)} {customer.tripCount === 1 ? 'trip' : 'trips'}{customer.lastRunOn ? ` · last ${shortDay(customer.lastRunOn)}` : ''}
        </span>
      </span>
      <ChevronRight className="size-4 text-fg-3 group-hover:text-accent" aria-hidden />
    </button>
  )
}

/** Rate range in whole CAD dollars. Applied on Apply/Enter so the grid doesn't refetch on every digit. */
function RateFilter({ rmin, rmax, onChange }: { rmin?: number; rmax?: number; onChange: (min?: number, max?: number) => void }) {
  const [open, setOpen] = useState(false)
  const [lo, setLo] = useState('')
  const [hi, setHi] = useState('')
  useEffect(() => {
    if (open) {
      setLo(rmin != null ? String(rmin) : '')
      setHi(rmax != null ? String(rmax) : '')
    }
  }, [open, rmin, rmax])
  const active = rmin != null || rmax != null
  const toNum = (v: string) => (v.trim() && /^\d+$/.test(v.replace(/[,$\s]/g, '')) ? Number(v.replace(/[,$\s]/g, '')) : undefined)
  const label = active ? `Rate ${rmin != null ? `$${formatInt(rmin)}` : 'any'} – ${rmax != null ? `$${formatInt(rmax)}` : 'any'}` : 'Rate'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="secondary" className={cn(active && 'text-accent')}>
          <SlidersHorizontal className="size-4" /> {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            onChange(toNum(lo), toNum(hi))
            setOpen(false)
          }}
        >
          <p className="text-[12px] text-fg-2">Rate range in CAD (USD rates compared at their frozen CAD value).</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1 text-[12px] font-medium text-fg-2">
              Min $
              <input inputMode="numeric" className={cn(inputCls, 'num border-line text-right')} value={lo} onChange={(e) => setLo(e.target.value)} placeholder="0" autoFocus />
            </label>
            <label className="grid gap-1 text-[12px] font-medium text-fg-2">
              Max $
              <input inputMode="numeric" className={cn(inputCls, 'num border-line text-right')} value={hi} onChange={(e) => setHi(e.target.value)} placeholder="Any" />
            </label>
          </div>
          <div className="flex justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                onChange(undefined, undefined)
                setOpen(false)
              }}
            >
              Clear
            </Button>
            <Button type="submit" size="sm">
              Apply
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/** Every trip on one lane, with its rate history. */
function LaneDrawer({ lane, customer, cur, onClose }: { lane: LaneSummary | null; customer: Customer | null; cur: 'cad' | 'orig'; onClose: () => void }) {
  const navigate = Route.useNavigate()
  const trips = useDispatches({ customer: customer?.id, lane: lane?.key, from: '0000-01-01', to: '9999-12-31' }, !!lane)
  const history = useLaneHistory(lane?.origin.id, lane?.destination.id, lane?.port?.id ?? null, customer?.id)
  const route = useRoutePlan(lane?.origin.id, lane?.destination.id, lane?.port?.id ?? null)
  const planned = lane ? toPlannedRoute(route.data, lane.origin, lane.destination, lane.port) : null
  const columns = useMemo(() => dispatchColumns(cur, { showCustomer: false }).filter((c) => !['origin', 'destination', 'port'].includes(c.id)), [cur])
  return (
    <Drawer open={!!lane} onOpenChange={(o) => !o && onClose()}>
      <DrawerContent side="right" title={lane ? laneLabel(lane) : 'Lane'} description={lane ? `${customer?.name ?? ''}${lane.port ? ` · via ${lane.port.name}` : ''}` : undefined} className="w-[min(46rem,100vw)]">
        {lane && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <Distance km={lane.plannedKm} className="font-medium" />
              <Button
                size="sm"
                className="ml-auto"
                onClick={() => void navigate({ to: '/dispatch/new', search: { customer: customer?.id, origin: lane.origin.id, destination: lane.destination.id, port: lane.port?.id } })}
              >
                <Plus className="size-4" /> New dispatch on this lane
              </Button>
            </div>
            <PlanMap planned={planned} loading={route.isFetching} className="h-48" />
            <LaneRatesPanel lane={history.data ?? lane} km={lane.plannedKm} customerName={customer?.name} loading={history.isFetching} />
            <h3 className="text-[11px] font-semibold tracking-wider text-fg-3 uppercase">
              Every trip on this lane <span className="font-normal tabular">· {formatInt(trips.data?.length ?? 0)}</span>
            </h3>
            <div className="flex h-80 flex-col">
              <DataGrid
                ariaLabel="Trips on this lane"
                exportName={`lane_${lane.origin.city}_${lane.destination.city}`}
                rows={trips.data ?? EMPTY_D}
                columns={columns}
                getRowId={(d) => d.id}
                loading={isWaiting(trips)}
                onOpen={(d) => void navigate({ to: '/dispatch/$dispatchId', params: { dispatchId: d.id } })}
                openOnClick
              />
            </div>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  )
}
