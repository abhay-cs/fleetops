import { createFileRoute } from '@tanstack/react-router'
import { Share2, Star, Upload } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { formatRate } from '@shared/format'
import {
  AVOID_RULE,
  cadPerUsGallonMicro,
  formatFuelDelta,
  formatFuelRate,
  NETWORK_LABEL,
  perUsGallonFromLitreMicro,
  searchFuelStops,
  usdPerGallonToCadPerLitreMicro,
  type FuelPriceFileResult,
  type FuelPriceNetwork,
  type FuelPriceStop,
} from '@shared/fuelPrices'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { SearchField } from '@/registry/components/search-field/search-field'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Tooltip } from '@/registry/components/tooltip/tooltip'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { FuelDriverSheet } from '~/components/ops/FuelDriverSheet'
import { isFailed, isWaiting, LoadFailed } from '~/components/ops/Loading'
import { Page, PageHeader, Panel } from '~/components/ops/Page'
import { useFuelPriceBoard, useFuelPriceHistory, useFuelPriceUploads, usePinFuelStop, useUploadFuelPrices } from '~/lib/queries'
import { cn } from '~/lib/utils'

const search = z.object({
  network: z.enum(['all', 'petro_pass_ca', 'cardlock', 'petro_pass_us']).optional().catch(undefined),
  view: z.enum(['pinned', 'all']).optional().catch(undefined),
  product: z.enum(['diesel', 'all']).optional().catch(undefined),
})

export const Route = createFileRoute('/fuel-prices')({ validateSearch: search, component: FuelPricesPage })

const EMPTY: FuelPriceStop[] = []
const STATUS_LABEL: Record<FuelPriceFileResult['status'], string> = {
  applied: 'Updated',
  skipped: 'Already imported',
  empty: 'No prices',
  failed: 'Not applied',
}

function FuelPricesPage() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const network = s.network ?? 'petro_pass_ca'
  const view = s.view ?? 'pinned'
  const product = s.product ?? 'diesel'
  const board = useFuelPriceBoard({
    network: network === 'all' ? undefined : network,
    pinned: view === 'pinned' ? '1' : undefined,
    product,
  })
  const uploads = useFuelPriceUploads()
  const pin = usePinFuelStop()
  const [q, setQ] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const data = board.data
  const fxRateMicro = data?.fxRateMicro ?? null
  const fxRateDate = data?.fxRateDate ?? null
  const stops = data?.stops ?? EMPTY
  const shown = useMemo(() => (q.trim() ? searchFuelStops(stops, q) : stops), [stops, q])

  const columns = useMemo<GridColumn<FuelPriceStop>[]>(() => {
    const pinCol: GridColumn<FuelPriceStop> = {
      id: 'pin',
      header: 'Pin',
      width: 56,
      align: 'center',
      sortable: false,
      value: (r) => (r.pinned ? 1 : 0),
      hideInExport: true,
      cell: (r) => (
        <button
          type="button"
          aria-pressed={r.pinned}
          aria-label={r.pinned ? `Unpin ${r.name}` : `Pin ${r.name}`}
          className={cn('grid size-6 place-items-center rounded text-fg-3 hover:bg-muted hover:text-fg', r.pinned && 'text-accent')}
          onClick={(e) => {
            e.stopPropagation()
            pin.mutate({ id: r.siteId, pinned: !r.pinned })
          }}
        >
          <Star className={cn('size-3.5', r.pinned && 'fill-current')} />
        </button>
      ),
    }
    const name = (header: string, width = 220): GridColumn<FuelPriceStop> => ({
      id: 'name',
      header,
      width,
      pinned: true,
      value: (r) => r.name,
      cell: (r) => <span className="block truncate font-medium">{r.name}</span>,
    })
    const text = (id: string, header: string, width: number, value: (r: FuelPriceStop) => string | null): GridColumn<FuelPriceStop> => ({
      id,
      header,
      width,
      value: (r) => value(r) ?? '',
      cell: (r) => {
        const v = value(r)
        return v ? <span className="block truncate">{v}</span> : <span className="text-fg-3">—</span>
      },
    })
    const litre: GridColumn<FuelPriceStop> = {
      id: 'litre',
      header: '$/L',
      width: 120,
      align: 'right',
      value: (r) => r.priceMicro,
      cell: (r) => <span className="num">{formatFuelRate(r.priceMicro, 'CAD', 'L')}</span>,
    }
    const usGallon: GridColumn<FuelPriceStop> = {
      id: 'gallon',
      header: '$/US gal',
      width: 130,
      align: 'right',
      value: (r) => perUsGallonFromLitreMicro(r.priceMicro),
      cell: (r) => <span className="num">{formatFuelRate(perUsGallonFromLitreMicro(r.priceMicro), 'CAD', 'gal')}</span>,
    }
    const fileRate: GridColumn<FuelPriceStop> = {
      id: 'price',
      header: 'Rate',
      width: 140,
      align: 'right',
      value: (r) => r.priceMicro,
      cell: (r) => <UsdTip micro={r.priceMicro} currency={r.currency} unit={r.unit} fxRateMicro={fxRateMicro} fxRateDate={fxRateDate} />,
    }
    const indexPrice: GridColumn<FuelPriceStop> = {
      ...fileRate,
      id: 'index',
      header: 'Index price',
      width: 140,
      cell: (r) => <span className="num">{formatFuelRate(r.priceMicro, r.currency, r.unit)}</span>,
    }
    // Petro-Pass US is US$ per US gallon; these show it in CAD at the latest Bank of Canada rate. Display only.
    const cadUsGallon = (r: FuelPriceStop) => (fxRateMicro == null ? null : cadPerUsGallonMicro(r.priceMicro, fxRateMicro))
    const cadLitre = (r: FuelPriceStop) => (fxRateMicro == null ? null : usdPerGallonToCadPerLitreMicro(r.priceMicro, fxRateMicro))
    const cadCol = (id: string, header: string, unit: 'L' | 'gal', micro: (r: FuelPriceStop) => number | null): GridColumn<FuelPriceStop> => ({
      id,
      header,
      width: 120,
      align: 'right',
      value: micro,
      exportValue: (r) => {
        const v = micro(r)
        return v == null ? null : v / 1_000_000
      },
      exportFormat: '0.0000',
      cell: (r) => {
        const v = micro(r)
        return v == null ? <span className="text-fg-3">—</span> : <span className="num">{formatFuelRate(v, 'CAD', unit)}</span>
      },
    })
    const usDefPrice: GridColumn<FuelPriceStop> = {
      id: 'def',
      header: 'DEF price',
      width: 140,
      align: 'right',
      value: (r) => r.defMicro,
      cell: (r) => {
        if (r.defMicro == null) return <span className="text-fg-3">—</span>
        return (
          <span className="num block leading-tight">
            {formatFuelRate(r.defMicro, r.currency, r.unit)}
            {fxRateMicro != null && <span className="block text-[11px] text-fg-3">CA{formatFuelRate(cadPerUsGallonMicro(r.defMicro, fxRateMicro), 'CAD', 'gal')}</span>}
          </span>
        )
      },
    }
    const defPrice: GridColumn<FuelPriceStop> = {
      id: 'def',
      header: 'DEF price',
      width: 130,
      align: 'right',
      value: (r) => r.defMicro,
      cell: (r) => <UsdTip micro={r.defMicro} currency={r.currency} unit={r.unit} fxRateMicro={fxRateMicro} fxRateDate={fxRateDate} />,
    }
    const gst: GridColumn<FuelPriceStop> = {
      id: 'gst',
      header: 'GST/HST',
      width: 120,
      align: 'right',
      value: (r) => r.gstMicro,
      cell: (r) => <TaxAmount micro={r.gstMicro} />,
    }
    const pst: GridColumn<FuelPriceStop> = {
      id: 'pst',
      header: 'PST/QST',
      width: 120,
      align: 'right',
      value: (r) => r.pstMicro,
      cell: (r) => <TaxAmount micro={r.pstMicro} />,
    }
    const excl: GridColumn<FuelPriceStop> = {
      id: 'salesTax',
      header: 'GST/HST/PST',
      width: 130,
      value: () => 'Excl.',
      cell: () => <ExclTax />,
    }
    const delta: GridColumn<FuelPriceStop> = {
      id: 'delta',
      header: 'Vs previous',
      width: 120,
      align: 'right',
      value: (r) => (r.previousPriceMicro == null ? null : r.priceMicro - r.previousPriceMicro),
      cell: (r) => {
        if (r.previousPriceMicro == null) return <span className="text-fg-3">—</span>
        const change = r.priceMicro - r.previousPriceMicro
        return <span className={cn('num', change > 0 ? 'text-error' : change < 0 ? 'text-approved' : 'text-fg-3')}>{formatFuelDelta(change, r.unit)}</span>
      },
    }
    const gap: GridColumn<FuelPriceStop> = {
      id: 'gap',
      header: 'Vs cheapest pinned',
      width: 150,
      align: 'right',
      value: (r) => r.peerGapMicro,
      cell: (r) => (r.peerGapMicro == null ? <span className="text-fg-3">—</span> : r.peerGapMicro === 0 ? <span className="text-fg-3">Cheapest</span> : <span className="num">{formatFuelDelta(r.peerGapMicro, r.unit)}</span>),
    }
    const signal: GridColumn<FuelPriceStop> = {
      id: 'signal',
      header: 'Call',
      width: 88,
      value: (r) => r.signal ?? '',
      cell: (r) => <Signal signal={r.signal} />,
    }
    const tail: GridColumn<FuelPriceStop>[] = [delta, gap, signal]
    if (product === 'all') tail.push({ id: 'product', header: 'Product', width: 200, value: (r) => r.product })

    if (network === 'petro_pass_us') {
      return [
        pinCol,
        text('loc', 'Location', 96, (r) => r.locType),
        text('store', 'Store #', 90, (r) => r.storeNo),
        name('Travel center'),
        text('state', 'State', 72, (r) => r.region),
        text('city', 'City/State', 160, (r) => r.city),
        indexPrice,
        cadCol('cadGal', 'CAD/gal', 'gal', cadUsGallon),
        cadCol('cadL', 'CAD/L', 'L', cadLitre),
        usDefPrice,
        ...tail,
      ]
    }
    if (network === 'cardlock') {
      return [pinCol, name('Site name'), text('region', 'Region', 140, (r) => r.region), litre, usGallon, gst, pst, ...tail]
    }
    if (network === 'all') {
      return [
        pinCol,
        name('Stop', 200),
        { id: 'network', header: 'List', width: 160, value: (r) => NETWORK_LABEL[r.network] },
        text('region', 'Region', 110, (r) => r.region),
        fileRate,
        gst,
        { ...pst, header: 'PST' },
        { ...defPrice, header: 'DEF' },
        ...tail,
      ]
    }
    return [pinCol, name('Site name'), text('region', 'Province', 96, (r) => r.region), litre, excl, ...tail]
  }, [fxRateDate, fxRateMicro, network, pin, product])

  const last = uploads.data?.[0]
  const summary = data?.summary

  return (
    <Page fill>
      <PageHeader
        title="Fuel prices"
        description="Upload the morning price files from Petro-Pass and Cardlock. Pinned stops are the ones drivers actually use."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => setShareOpen(true)}>
              <Share2 className="size-3.5" /> Share with drivers
            </Button>
            <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
              <Upload className="size-3.5" /> Upload prices
            </Button>
          </div>
        }
      />
      <Panel bodyClassName="flex flex-wrap items-end gap-x-8 gap-y-3 p-3">
        <Stat label="As of" value={data?.asOf ?? 'No file yet'} hint={data?.uploadCount ? `${data.uploadCount} file${data.uploadCount === 1 ? '' : 's'} for this date` : last ? `Last file ${last.filename}` : 'Drop in this morning’s CSVs'} />
        <Stat label="Cheapest pinned" value={summary?.cheapest ? formatFuelRate(summary.cheapest.priceMicro, summary.cheapest.currency, summary.cheapest.unit) : '—'} sub={cadPerLitreText(summary?.cheapest, fxRateMicro)} hint={summary?.cheapest ? `${summary.cheapest.name}, ${summary.cheapest.region}` : 'Pin stops to compare them'} />
        <Stat label="Dearest pinned" value={summary?.dearest ? formatFuelRate(summary.dearest.priceMicro, summary.dearest.currency, summary.dearest.unit) : '—'} sub={cadPerLitreText(summary?.dearest, fxRateMicro)} hint={summary?.dearest ? `${summary.dearest.name}, ${summary.dearest.region}` : undefined} />
        <Stat label="Call" value={summary ? `${summary.go} go · ${summary.avoid} avoid` : '—'} />
      </Panel>
      <p className="-mt-2 text-[11px] text-fg-3">{AVOID_RULE}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72 [&_label]:sr-only">
          <SearchField label="Search stops" placeholder="Stop, city, or state (e.g. ND)" value={q} onValueChange={setQ} />
        </div>
        <SegmentedControl
          label="Stops"
          value={view}
          onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, view: v === 'pinned' ? undefined : 'all' }), replace: true })}
          options={[
            { value: 'pinned', label: 'Pinned' },
            { value: 'all', label: 'All stops' },
          ]}
        />
        <SegmentedControl
          label="Price list"
          value={network}
          onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, network: v === 'petro_pass_ca' ? undefined : (v as FuelPriceNetwork | 'all') }), replace: true })}
          options={[
            { value: 'petro_pass_ca', label: 'Petro-Pass Canada' },
            { value: 'cardlock', label: 'Cardlock' },
            { value: 'petro_pass_us', label: 'Petro-Pass US' },
            { value: 'all', label: 'All lists' },
          ]}
        />
        <SegmentedControl
          label="Product"
          value={product}
          onValueChange={(v) => void navigate({ search: (prev) => ({ ...prev, product: v === 'diesel' ? undefined : 'all' }), replace: true })}
          options={[
            { value: 'diesel', label: 'Diesel' },
            { value: 'all', label: 'All products' },
          ]}
        />
      </div>
      {network === 'petro_pass_us' && (
        <p className="rounded-lg bg-info-bg px-2.5 py-1.5 text-xs text-fg-2">
          {fxRateMicro == null ? (
            'No exchange rate yet, so CAD prices are not shown.'
          ) : (
            <>
              CAD prices use the Bank of Canada rate <b className="num font-semibold text-fg">{formatRate(fxRateMicro)}</b> (USD→CAD{fxRateDate ? `, ${fxRateDate}` : ''}). 1 US gallon = 3.785 L.
            </>
          )}
        </p>
      )}
      {isFailed(board) ? (
        <LoadFailed query={board} what="fuel prices" className="rounded-panel border border-line bg-surface" />
      ) : (
        <DataGrid
          ariaLabel="Fuel stop prices"
          exportName={`fuel-prices_${network}_${data?.asOf ?? 'latest'}`}
          rows={shown}
          columns={columns}
          getRowId={(r) => r.id}
          loading={isWaiting(board)}
          openOnClick
          expanded={expanded}
          onExpandedChange={setExpanded}
          onOpen={(row) => setExpanded((cur) => ({ ...cur, [row.id]: !cur[row.id] }))}
          renderDetail={(row) => <History row={row} fxRateMicro={fxRateMicro} fxRateDate={fxRateDate} />}
          empty={
            q.trim() && stops.length ? (
              <EmptyState title="No stops match" description={`Nothing on this list matches “${q.trim()}”. A province or state code like ND matches that region only.`} />
            ) : view === 'pinned' ? (
              <EmptyState
                title="No pinned stops on this list"
                description="Pin the stops drivers use. The cheapest pinned stop in a province is marked Go."
                action={
                  <Button type="button" size="sm" variant="secondary" onClick={() => void navigate({ search: (prev) => ({ ...prev, view: 'all' }), replace: true })}>
                    Show all stops
                  </Button>
                }
              />
            ) : (
              <EmptyState title="No prices yet" description="Upload a Petro-Pass or Cardlock CSV. A regional file only updates the stops it includes." action={<Button type="button" size="sm" onClick={() => setUploadOpen(true)}>Upload prices</Button>} />
            )
          }
        />
      )}
      <FuelDriverSheet
        open={shareOpen}
        onOpenChange={setShareOpen}
        stops={data?.stops ?? EMPTY}
        productLabel={product === 'diesel' ? 'Diesel' : 'All products'}
        fxRateMicro={data?.fxRateMicro ?? null}
        onShowAll={() => void navigate({ search: (prev) => ({ ...prev, view: 'all' }), replace: true })}
      />
      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} />
    </Page>
  )
}

/** "CA$1.4257/L" under a US$/gal price; nothing for CAD prices or before a rate is stored. */
function cadPerLitreText(stop: Pick<FuelPriceStop, 'priceMicro' | 'currency' | 'unit'> | null | undefined, fxRateMicro: number | null): string | undefined {
  if (!stop || stop.currency !== 'USD' || stop.unit !== 'gal' || fxRateMicro == null) return undefined
  return `CA${formatFuelRate(usdPerGallonToCadPerLitreMicro(stop.priceMicro, fxRateMicro), 'CAD', 'L')}`
}

function Stat({ label, value, sub, hint }: { label: string; value: string; sub?: string; hint?: string }) {
  return (
    <div className="min-w-36">
      <p className="text-[11px] font-medium tracking-wide text-fg-3 uppercase">{label}</p>
      <p className="num text-[15px] font-medium text-fg">{value}</p>
      {sub && <p className="num text-xs text-fg-2">{sub}</p>}
      {hint && <p className="max-w-sm text-[11px] text-fg-3">{hint}</p>}
    </div>
  )
}

function UsdTip({
  micro,
  currency,
  unit,
  fxRateMicro,
  fxRateDate,
}: {
  micro: number | null
  currency: 'CAD' | 'USD'
  unit: 'L' | 'gal'
  fxRateMicro: number | null
  fxRateDate: string | null
}) {
  if (micro == null) return <span className="text-fg-3">—</span>
  const text = formatFuelRate(micro, currency, unit)
  if (currency !== 'USD' || unit !== 'gal' || fxRateMicro == null) return <span className="num">{text}</span>
  const perGal = cadPerUsGallonMicro(micro, fxRateMicro)
  const perLitre = usdPerGallonToCadPerLitreMicro(micro, fxRateMicro)
  return (
    <Tooltip
      content={
        <span className="block max-w-64 space-y-0.5 text-left text-xs leading-snug">
          <span className="block">
            <b className="num">${(perGal / 1_000_000).toFixed(4)}</b> CAD per US gallon
          </span>
          <span className="block">
            <b className="num">${(perLitre / 1_000_000).toFixed(4)}</b> CAD per litre
          </span>
          <span className="block">
            Bank of Canada {formatRate(fxRateMicro)}
            {fxRateDate ? `, ${fxRateDate}` : ''}
          </span>
        </span>
      }
    >
      <span tabIndex={0} className="num underline decoration-fg-3 decoration-dotted underline-offset-4">
        {text}
      </span>
    </Tooltip>
  )
}

function ExclTax() {
  return (
    <Tooltip content={<span className="block max-w-64 text-left text-xs leading-snug">This price excludes GST/HST. The Petro-Pass Canada file does not list GST, HST, or PST.</span>}>
      <span tabIndex={0} className="underline decoration-fg-3 decoration-dotted underline-offset-4">
        Excl.
      </span>
    </Tooltip>
  )
}

function TaxAmount({ micro }: { micro: number | null }) {
  if (micro == null) return <span className="text-fg-3">—</span>
  return <span className="num">{formatFuelRate(micro, 'CAD', 'L')}</span>
}

function Signal({ signal }: { signal: 'go' | 'avoid' | null }) {
  if (!signal) return <span className="text-fg-3">—</span>
  return (
    <span className={cn('inline-flex h-5 items-center rounded-full px-1.5 text-[11px] font-medium', signal === 'go' ? 'bg-approved-bg text-approved' : 'bg-error-bg text-error')}>
      {signal === 'go' ? 'Go' : 'Avoid'}
    </span>
  )
}

function History({ row, fxRateMicro, fxRateDate }: { row: FuelPriceStop; fxRateMicro: number | null; fxRateDate: string | null }) {
  const history = useFuelPriceHistory(row.siteId, row.product, true)
  const points = history.data?.points ?? []
  return (
    <div className="grid gap-3 px-3 py-3 sm:grid-cols-[16rem_1fr]">
      <div className="text-xs text-fg-2">
        <p className="font-medium text-fg">{row.name}</p>
        <p>
          {NETWORK_LABEL[row.network]} · {row.region}
          {row.locType ? ` · ${row.locType}` : ''}
          {row.storeNo ? ` · store ${row.storeNo}` : ''}
        </p>
        <p className="mt-1">{row.product}</p>
        {row.network === 'petro_pass_ca' && <p>Price excludes GST/HST</p>}
        {row.network === 'cardlock' && <p>{formatFuelRate(perUsGallonFromLitreMicro(row.priceMicro), 'CAD', 'gal')} per US gallon</p>}
        {row.currency === 'USD' && row.unit === 'gal' && fxRateMicro != null && (
          <p>
            CA{formatFuelRate(cadPerUsGallonMicro(row.priceMicro, fxRateMicro), 'CAD', 'gal')} · CA{formatFuelRate(usdPerGallonToCadPerLitreMicro(row.priceMicro, fxRateMicro), 'CAD', 'L')} (Bank of Canada {formatRate(fxRateMicro)}
            {fxRateDate ? `, ${fxRateDate}` : ''})
          </p>
        )}
        {row.gstMicro != null && <p>GST/HST {formatFuelRate(row.gstMicro, 'CAD', 'L')}</p>}
        {row.pstMicro != null && <p>PST/QST {formatFuelRate(row.pstMicro, 'CAD', 'L')}</p>}
        {row.totalMicro != null && <p>With sales tax {formatFuelRate(row.totalMicro, row.currency, row.unit)}</p>}
        {row.retailMicro != null && <p>Retail {formatFuelRate(row.retailMicro, row.currency, row.unit)} · save {formatFuelRate(row.savingsMicro, row.currency, row.unit)}</p>}
        {row.defMicro != null && <p>DEF {formatFuelRate(row.defMicro, row.currency, row.unit)}</p>}
        {row.defMicro != null && row.currency === 'USD' && row.unit === 'gal' && fxRateMicro != null && <p>DEF CA{formatFuelRate(cadPerUsGallonMicro(row.defMicro, fxRateMicro), 'CAD', 'gal')}</p>}
      </div>
      {history.isPending ? (
        <p className="text-xs text-fg-3">Loading history…</p>
      ) : points.length === 0 ? (
        <p className="text-xs text-fg-3">No earlier prices stored for this stop.</p>
      ) : (
        <table className="w-full max-w-md text-left text-xs">
          <thead className="text-fg-3">
            <tr>
              <th className="py-1 font-medium">Date</th>
              <th className="py-1 text-right font-medium">Rate</th>
              <th className="py-1 text-right font-medium">Change</th>
            </tr>
          </thead>
          <tbody>
            {[...points].reverse().map((p) => (
              <tr key={`${p.asOf}-${p.product}`} className="border-t border-line-subtle">
                <td className="num py-1">{p.asOf}</td>
                <td className="num py-1 text-right">{formatFuelRate(p.priceMicro, p.currency, p.unit)}</td>
                <td className={cn('num py-1 text-right', (p.changeMicro ?? 0) > 0 ? 'text-error' : (p.changeMicro ?? 0) < 0 ? 'text-approved' : 'text-fg-3')}>{formatFuelDelta(p.changeMicro, p.unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function UploadDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const upload = useUploadFuelPrices()
  const input = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [results, setResults] = useState<FuelPriceFileResult[] | null>(null)

  const add = (list: FileList | File[] | null) => {
    if (!list) return
    const next = [...files]
    for (const file of list) {
      if (!next.some((f) => f.name === file.name && f.size === file.size)) next.push(file)
    }
    setFiles(next)
    setResults(null)
  }

  const submit = () => {
    if (!files.length) return
    upload.mutate(files, {
      onSuccess: (res) => {
        setResults(res.files)
        const applied = res.files.filter((f) => f.status === 'applied')
        const stops = applied.reduce((n, f) => n + f.rowCount, 0)
        toast.success(applied.length ? `Updated ${stops} stop prices` : 'No new prices in those files')
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : 'Upload failed'),
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setFiles([])
          setResults(null)
        }
        onOpenChange(next)
      }}
    >
      <DialogContent title="Upload price files" description="One or more CSVs from the same morning. Petro-Pass Canada, Cardlock, and the US truck report can go in together." style={{ width: 'min(36rem, calc(100vw - 2rem))' }}>
        <div
          className="mt-3 rounded-panel border border-dashed border-line bg-muted/40 px-4 py-6 text-center"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            add(e.dataTransfer.files)
          }}
        >
          <p className="text-sm text-fg">Drop CSV files here</p>
          <p className="mt-1 text-xs text-fg-3">A regional Petro-Pass file only updates the stops it lists.</p>
          <Button type="button" size="sm" variant="secondary" className="mt-3" onClick={() => input.current?.click()}>
            Choose files
          </Button>
          <input
            ref={input}
            type="file"
            accept=".csv,text/csv"
            multiple
            className="sr-only"
            onChange={(e) => {
              add(e.target.files)
              e.target.value = ''
            }}
          />
        </div>
        {files.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {files.map((file) => {
              const result = results?.find((r) => r.filename === file.name)
              return (
                <li key={`${file.name}-${file.size}`} className="flex items-baseline justify-between gap-3 rounded-lg px-1 py-1">
                  <span className="truncate">{file.name}</span>
                  <span className={cn('shrink-0 text-xs', result?.status === 'failed' || result?.status === 'empty' ? 'text-error' : 'text-fg-3')}>
                    {result ? `${STATUS_LABEL[result.status]}${result.rowCount ? ` · ${result.rowCount}` : ''}${result.error ? ` · ${result.error}` : ''}` : 'Ready'}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button type="button" size="sm" loading={upload.isPending} disabled={!files.length || upload.isPending} onClick={submit}>
            Update prices
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
