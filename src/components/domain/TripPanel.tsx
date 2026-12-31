import { Link } from '@tanstack/react-router'
import { CheckCircle2, Fuel, Receipt } from 'lucide-react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { formatKm, formatLitres, formatMiles, formatMinor, formatPerMile } from '@shared/format'
import type { StopMark, Trip } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Drawer, DrawerContent } from '@/registry/components/drawer/drawer'
import { Money } from '~/components/ops/Money'
import { StatusPill } from '~/components/ops/StatusPill'
import { UnitChip } from '~/components/ops/UnitChip'
import { useDocument, useSetReviewStatus } from '~/lib/queries'
import { KmPerL, SamsaraTick } from '~/modules/trips/columns'
import { Fact, FlagsList, SourcePhoto } from './RecordPanel'
import { LegsTable } from './TripLoads'

export const MARK_LABEL: Record<StopMark, string> = { empty: 'MT', loaded: 'LD', border: 'Border', live_load: 'Live load', live_unload: 'Live unld', hook: 'Hook', drop: 'Drop', switch: 'SW' }

function Section({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg-2">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  )
}

const th = 'px-2 py-1.5 text-left text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase'
const td = 'px-2 py-1.5 text-[12.5px]'

/** Read-only lines of an envelope: fill-ups, stops (with the trailer), expenses, layovers. */
export function TripLines({ trip, cur }: { trip: Trip; cur: 'cad' | 'orig' }) {
  return (
    <div className="space-y-5">
      <Section title={`Fill-ups (${trip.fuel.length})`} icon={<Fuel className="size-3.5" />}>
        <div className="overflow-x-auto rounded-lg border border-line-subtle">
          <table className="w-full">
            <thead className="bg-muted"><tr><th className={th}>Date</th><th className={th}>Kind</th><th className={th}>Where</th><th className={`${th} text-right`}>As written</th><th className={`${th} text-right`}>Litres</th><th className={th} title="Matched to a Petro-Pass transaction">PP</th></tr></thead>
            <tbody className="divide-y divide-line-subtle">
              {trip.fuel.map((f) => (
                <tr key={f.id}>
                  <td className={`${td} num`}>{f.date.slice(5)}</td>
                  <td className={`${td} capitalize`}>{f.kind === 'def' ? 'DEF' : f.kind}</td>
                  <td className={`${td} truncate`}>{f.station}, {f.city} {f.region}</td>
                  <td className={`${td} num text-right`}>{f.qty} {f.qtyUnit === 'gal' ? 'G' : 'L'}</td>
                  <td className={`${td} num text-right`}>{f.litres.toFixed(1)}</td>
                  <td className={td}>{f.purchaseId ? <span className="text-approved" title="Matched to Petro-Pass">✓</span> : <span className="text-fg-3" title="No Petro-Pass transaction yet">·</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={`Stops (${trip.stops.length})`}>
        <div className="overflow-x-auto rounded-lg border border-line-subtle">
          <table className="w-full">
            <thead className="bg-muted"><tr><th className={th}>Date</th><th className={th}>City</th><th className={th}>Customer</th><th className={th}>Trailer</th><th className={th}>Marked</th></tr></thead>
            <tbody className="divide-y divide-line-subtle">
              {trip.stops.map((s) => (
                <tr key={s.id}>
                  <td className={`${td} num`}>{s.date.slice(5)}</td>
                  <td className={td}>{s.city}, {s.region}</td>
                  <td className={`${td} max-w-32 truncate`}>{s.customer}</td>
                  <td className={td}>{s.trailer ? <UnitChip unit={s.trailer} /> : <span className="num rounded bg-review-bg px-1.5 text-review" title="Not on the trailer list">{s.rawTrailerText || '—'}</span>}</td>
                  <td className={`${td} text-[11px] text-fg-2`}>{s.marks.map((m) => MARK_LABEL[m]).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={`Expenses (${trip.expenses.length})`} icon={<Receipt className="size-3.5" />}>
        {trip.expenses.length ? (
          <div className="overflow-x-auto rounded-lg border border-line-subtle">
            <table className="w-full">
              <thead className="bg-muted"><tr><th className={th}>Date</th><th className={th}>Unit</th><th className={th}>What</th><th className={`${th} text-right`}>Written</th><th className={`${th} text-right`}>CAD (BoC)</th></tr></thead>
              <tbody className="divide-y divide-line-subtle">
                {trip.expenses.map((e) => (
                  <tr key={e.id}>
                    <td className={`${td} num`}>{e.date.slice(5)}</td>
                    <td className={`${td} num`}>{e.rawUnitText}</td>
                    <td className={td}>{e.description}<span className="block text-[11px] text-fg-3">{e.location}</span></td>
                    <td className={`${td} num text-right text-fg-2`}>{[e.usdWrittenMinor != null && `US${formatMinor(e.usdWrittenMinor)}`, e.cadWrittenMinor != null && formatMinor(e.cadWrittenMinor)].filter(Boolean).join(' / ')}</td>
                    <td className={`${td} text-right`}><Money money={e.money} mode={cur} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-fg-3">No expenses on this envelope.</p>
        )}
      </Section>
      {trip.layovers.length > 0 && (
        <Section title="Layovers">
          <ul className="space-y-1 text-[12.5px]">{trip.layovers.map((l) => <li key={l.id}><span className="num">{l.from.slice(5)} → {l.to.slice(5)}</span> · {l.location}</li>)}</ul>
        </Section>
      )}
    </div>
  )
}

export function TripPanel({ trip, cur, onClose }: { trip: Trip | null; cur: 'cad' | 'orig'; onClose: () => void }) {
  const approve = useSetReviewStatus('trips')
  const doc = useDocument(trip?.documentId ?? '')
  const t = trip
  return (
    <Drawer open={!!t} onOpenChange={(o) => !o && onClose()}>
      <DrawerContent side="right" title={t ? `Trip ${t.tripNumbers.join(', ')}` : 'Trip'} description={t ? `${t.startDate} → ${t.endDate}` : undefined} className="w-[min(56rem,100vw)]">
        {t && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={t.reviewStatus} />
              {t.unit && <UnitChip unit={t.unit} />}
              {t.trailers.map((u) => <UnitChip key={u.id} unit={u} />)}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <Fact label="Odometer">{t.odometerStartKm != null && t.odometerEndKm != null ? `${t.odometerStartKm.toLocaleString('en-CA')} → ${t.odometerEndKm.toLocaleString('en-CA')}` : null}</Fact>
              <Fact label="Distance">
                <span className="inline-flex items-center gap-1.5">{formatKm(t.km)} · {formatMiles(t.miles)} <SamsaraTick status={t.samsara.status} detail={t.samsara.detail} /></span>
              </Fact>
              <Fact label={t.drivers.length > 1 ? 'Drivers (team)' : 'Driver'}>{t.drivers.map((d) => d.name).filter(Boolean).join(' + ')}</Fact>
              <Fact label="Loads">
                {t.loads.length ? `${t.loads.length} from dispatch` : t.rateMinorPerMile != null ? `Rate ${formatMinor(t.rateMinorPerMile)}/mi (no dispatch)` : <span className="text-review">Not linked yet</span>}
              </Fact>
              <Fact label="Earnings">
                {formatMinor(t.earningsCadMinor)}
                {t.earningsCadMinor != null && t.miles ? <span className="ml-1 text-[12px] font-normal text-fg-2">· {formatPerMile(t.earningsCadMinor / t.miles)}</span> : null}
              </Fact>
              <Fact label="Driver pay">
                {t.driverPay.totalCadMinor != null ? formatMinor(t.driverPay.totalCadMinor) : <span className="text-fg-3">{t.loads.length ? 'Not set on the dispatch yet' : 'Link the loads'}</span>}
                {t.driverPay.loadsWithoutPay.length > 0 &&<span className="ml-1 text-[12px] font-normal text-review">· see review</span>}
              </Fact>
              <Fact label="Diesel · DEF · reefer">{`${formatLitres(t.totals.dieselL)} · ${formatLitres(t.totals.defL)} · ${formatLitres(t.totals.reeferL)}`}</Fact>
              <Fact label="Fuel charged">{t.totals.fuelCadMinor ? formatMinor(t.totals.fuelCadMinor) : <span className="text-fg-3">Awaiting Petro-Pass</span>}</Fact>
              <Fact label="Fuel km/L"><KmPerL value={t.totals.kmPerL} /></Fact>
            </dl>
            <p className="rounded-lg bg-muted p-2.5 text-xs text-fg-2">{t.samsara.detail}</p>
            <LegsTable trip={t} />
            <TripLines trip={t} cur={cur} />
            <Section title="Open flags">
              <FlagsList flags={doc.data?.flags ?? []} />
              {!t.documentId && t.openFlags > 0 && <p className="text-xs text-fg-3">{t.openFlags} open flag(s) on this trip.</p>}
            </Section>
            <Section title="Source">
              <SourcePhoto documentId={t.documentId} />
            </Section>
            <div className="sticky bottom-0 -mx-1 flex flex-wrap gap-2 bg-surface px-1 pt-2">
              {t.documentId && (
                <Link to="/review/$documentId" params={{ documentId: t.documentId }} className="inline-flex h-8 items-center rounded-control border border-line px-3 text-[13px] hover:bg-muted">
                  Review envelope
                </Link>
              )}
              {t.reviewStatus !== 'approved' && (
                <Button
                  size="sm"
                  loading={approve.isPending}
                  onClick={() => approve.mutate({ ids: [t.id], status: 'approved' }, { onSuccess: () => { toast.success('Trip approved'); onClose() }, onError: (e) => toast.error(e.message) })}
                >
                  <CheckCircle2 className="size-4" /> Approve
                </Button>
              )}
            </div>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  )
}
