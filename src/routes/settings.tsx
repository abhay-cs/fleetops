import { createFileRoute } from '@tanstack/react-router'
import { formatRate } from '@shared/format'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { Sparkline } from '@/registry/components/sparkline/sparkline'
import { SamsaraSettings } from '~/components/domain/SamsaraSettings'
import { Page, PageHeader, Panel } from '~/components/ops/Page'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/registry/components/button/button'
import { Switch } from '@/registry/components/switch/switch'
import { inputCls } from '~/components/domain/ReviewField'
import { useFuelStatus, useFuelTarget, useFx, useHealth, useMe, useOrdersSetting, useSetFuelTarget, useSetOrdersSetting, useSetTripNumbers, useTripNumbers, useUsage } from '~/lib/queries'
import { Bone } from '~/components/ops/Loading'
import { useTheme } from '~/lib/theme'

export const Route = createFileRoute('/settings')({ component: Settings })

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
      <span className="text-fg-2">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  )
}

function Settings() {
  const { theme, setTheme } = useTheme()
  const me = useMe()
  const health = useHealth()
  const fx = useFx()

  return (
    <Page className="max-w-4xl">
      <PageHeader title="Settings" />
      <Panel title="Appearance">
        <Row label="Theme">
          <SegmentedControl label="Theme" value={theme} onValueChange={(v) => setTheme(v as 'light' | 'dark')} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
        </Row>
      </Panel>
      <Panel title="Access" description="Office users sign in through Cloudflare Access; there are no passwords in this app.">
        <div className="divide-y divide-line-subtle">
          <Row label="Signed in as">{me.data?.email ?? (me.isError ? 'Not signed in' : '…')}</Row>
          <Row label="Who can sign in">Managed in Cloudflare Zero Trust → Access → Applications (email allow-list)</Row>
        </div>
      </Panel>
      <ScanUsagePanel />
      <OrdersPanel />
      <TripNumbersPanel />
      <FuelTargetPanel />
      <SamsaraSettings />
      <PetroPassSettings />
      <Panel title="Exchange rate" description="Bank of Canada Valet API, series FXUSDCAD, synced on weekdays after publication">
        {fx.data ? (
          <div className="divide-y divide-line-subtle">
            <Row label="Latest USD/CAD"><span className="num">{formatRate(fx.data.rateMicro)}</span> ({fx.data.rateDate})</Row>
            <Row label="Last sync">{fx.data.lastSyncAt.replace('T', ' ').slice(0, 16)} UTC</Row>
            <div className="py-3">
              <Sparkline data={fx.data.series.map((s) => s.rateMicro / 1_000_000)} labels={fx.data.series.map((s) => s.date)} label="USD/CAD, last 90 business days" width={600} height={60} formatValue={(v) => v.toFixed(4)} />
            </div>
          </div>
        ) : (
          <div className="h-24 animate-pulse rounded bg-muted" />
        )}
      </Panel>
      <Panel title="System">
        <div className="divide-y divide-line-subtle">
          <Row label="API">{health.data?.ok ? <span className="text-approved">Worker reachable · D1 {health.data.db}</span> : health.isError ? <span className="text-error">Unreachable</span> : '…'}</Row>
        </div>
      </Panel>
    </Page>
  )
}

/** The weekly Petro-Pass purchases file, uploaded on the Fuel page. */
function PetroPassSettings() {
  const s = useFuelStatus()
  const d = s.data
  return (
    <Panel title="Petro-Pass fuel" description={d?.weekly ? 'The weekly purchases file (Excel or CSV) is uploaded on the Fuel page. Every purchase is saved; trip sheets pick up their truck\'s purchases. Purchases already saved are skipped.' : 'Transactions arrive by email (CSV) each business day and are matched to trip envelopes. Duplicates in a report are skipped.'}>
      {d ? (
        <div className="space-y-3">
          <div className="divide-y divide-line-subtle">
            {d.inbox && <Row label="Report address"><span className="num rounded bg-muted px-1.5 py-0.5">{d.inbox}</span></Row>}
            <Row label="Last report">{d.lastReportAt ? `${d.lastReportAt.slice(0, 16).replace('T', ' ')} UTC` : 'None yet'}{d.staleDays > (d.weekly ? 8 : 1) && <span className={d.staleDays > (d.weekly ? 14 : 3) ? 'ml-2 text-error' : 'ml-2 text-review'}>· {d.staleDays} {d.weekly ? 'days' : 'business days'} ago</span>}</Row>
            <Row label="Purchases to check">{Object.entries(d.issues).filter(([k]) => k !== 'matched' && k !== 'no_trip').reduce((n, [, v]) => n + v, 0)} of {Object.values(d.issues).reduce((a, b) => a + b, 0).toLocaleString()}</Row>
          </div>
          <div className="overflow-hidden rounded-lg border border-line-subtle">
            <table className="w-full text-[12.5px]">
              <thead className="bg-muted text-left text-[10.5px] font-semibold tracking-wide text-fg-3 uppercase">
                <tr><th className="px-3 py-1.5">Received</th><th className="px-3 py-1.5">File</th><th className="px-3 py-1.5 text-right">Purchases</th><th className="px-3 py-1.5 text-right">Already saved</th></tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {d.reports.slice(0, 6).map((r) => (
                  <tr key={r.id}><td className="num px-3 py-1.5">{r.receivedAt.slice(0, 10)}</td><td className="num truncate px-3 py-1.5 text-fg-2">{r.filename}</td><td className="num px-3 py-1.5 text-right">{r.rows}</td><td className="num px-3 py-1.5 text-right">{r.duplicates || '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <Bone className="h-40 rounded-lg" />
      )}
    </Panel>
  )
}

const monthLong = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayLong = new Intl.DateTimeFormat('en-CA', { month: 'long', day: 'numeric', timeZone: 'UTC' })

/** Photos read by the model this month, against the plan's limits. Manual entries never count. */
function ScanUsagePanel() {
  const u = useUsage()
  const d = u.data
  return (
    <Panel title="Scans this month" description="Each photo the app reads counts as one scan. Typing a record in by hand doesn't count.">
      {d ? (
        <div className="space-y-4">
          <p className="text-[13px] text-fg-2">
            {monthLong.format(new Date(`${d.month}-01T00:00:00Z`))} · resets on {dayLong.format(new Date(`${d.resetsOn}T00:00:00Z`))}
          </p>
          <UsageBar label="Trip sheets" used={d.tripSheets.used} limit={d.tripSheets.limit} />
          <UsageBar label="Work orders" used={d.workOrders.used} limit={d.workOrders.limit} />
          <div className="divide-y divide-line-subtle border-t border-line-subtle">
            <Row label="Photos waiting because a limit was reached">
              <span className={d.held ? 'font-medium text-review' : 'text-fg-3'}>{d.held || 'None'}</span>
            </Row>
            <Row label="When a limit is reached">
              <span className="max-w-sm text-fg-2">Photos are still saved. They wait in the review queue to be typed in, or are read when the month resets.</span>
            </Row>
          </div>
        </div>
      ) : (
        <div className="h-36 animate-pulse rounded bg-muted" />
      )}
    </Panel>
  )
}

function UsageBar({ label, used, limit }: { label: string; used: number; limit: number }) {
  const share = limit ? Math.min(1, used / limit) : 0
  const left = Math.max(0, limit - used)
  const tone = used >= limit ? 'bg-error' : share >= 0.8 ? 'bg-review' : 'bg-approved'
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
        <span className="font-medium">{label}</span>
        <span className="num text-fg-2">
          {used} of {limit} used · <span className={used >= limit ? 'text-error' : share >= 0.8 ? 'text-review' : 'text-fg'}>{left} left</span>
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" role="meter" aria-label={`${label} scans used`} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  )
}

/** Dispatch issues the trip number and the driver writes it on the envelope. It continues from the fleet's last number. */
/** The fleet fuel-efficiency target (km/L): the target line and the good/below colouring on every fuel screen. */
function FuelTargetPanel() {
  const q = useFuelTarget()
  const save = useSetFuelTarget()
  const [draft, setDraft] = useState<number | null>(null)
  const s = q.data
  const value = draft ?? s?.kmPerL ?? 3
  const changed = !!s && draft != null && Math.abs(draft - s.kmPerL) > 1e-9
  const pct = s ? ((value - s.min) / (s.max - s.min)) * 100 : 0
  return (
    <Panel title="Fleet fuel target" description="The km/L the fleet aims for. Fuel economy on the unit pages, the monthly reports and Fleet analytics is marked good or below against it.">
      {!s ? (
        <div className="h-16 animate-pulse rounded bg-muted" />
      ) : (
        <div className="space-y-3 py-1">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="fuel-target" className="text-[13px] text-fg-2">
              Target
            </label>
            <span className="text-2xl font-semibold tabular">
              {value.toFixed(1)} <span className="text-sm font-normal text-fg-3">km/L</span>
            </span>
          </div>
          <input
            id="fuel-target"
            type="range"
            min={s.min}
            max={s.max}
            step={s.step}
            value={value}
            onChange={(e) => setDraft(Number(e.target.value))}
            aria-valuetext={`${value.toFixed(1)} km/L`}
            className="h-2 w-full cursor-pointer appearance-none rounded-full accent-(--accent)"
            style={{ background: `linear-gradient(to right, var(--accent) ${pct}%, var(--surface-muted) ${pct}%)` }}
          />
          <div className="flex justify-between text-[11.5px] text-fg-3 tabular">
            <span>{s.min.toFixed(1)}</span>
            <span>{s.max.toFixed(1)} km/L</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <p className="mr-auto text-[12.5px] text-fg-3">
              {changed ? `Was ${s.kmPerL.toFixed(1)} km/L.` : s.kmPerL === s.default ? 'The starting target.' : `Starting target was ${s.default.toFixed(1)} km/L.`} Changes are logged.
            </p>
            {changed && (
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            )}
            {!changed && s.kmPerL !== s.default && (
              <Button size="sm" variant="ghost" onClick={() => setDraft(s.default)}>
                Back to {s.default.toFixed(1)}
              </Button>
            )}
            {changed && (
              <Button
                size="sm"
                loading={save.isPending}
                onClick={() =>
                  save.mutate(value, {
                    onSuccess: (r) => {
                      setDraft(null)
                      toast.success(`Fleet fuel target is now ${r.kmPerL.toFixed(1)} km/L`)
                    },
                    onError: (e) => toast.error(e.message),
                  })
                }
              >
                Save {value.toFixed(1)} km/L
              </Button>
            )}
          </div>
        </div>
      )}
    </Panel>
  )
}

function TripNumbersPanel() {
  const settings = useTripNumbers()
  const set = useSetTripNumbers()
  const [last, setLast] = useState('')
  const d = settings.data
  const submit = () => {
    const n = Number(last.replace(/[\s,]/g, ''))
    if (!Number.isInteger(n) || n < 0) return toast.error('Enter the last trip number as a whole number, like 6411.')
    set.mutate(n, {
      onSuccess: (r) => {
        setLast('')
        toast.success(`The next trip is ${r.next}`)
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : 'Could not save that'),
    })
  }
  return (
    <Panel title="Trip numbers" description="Dispatch gives each load its trip number, and the driver writes it on the trip envelope. Tell it where the fleet's own numbering left off.">
      {d ? (
        <div className="divide-y divide-line-subtle">
          <Row label="Next trip number"><span className="num font-medium">{d.next}</span></Row>
          <Row label="Last issued here">{d.lastIssued ?? 'None yet'}</Row>
          <Row label="The fleet's last trip number">
            <span className="flex items-center gap-2">
              <input className={`${inputCls} num w-28 text-right`} inputMode="numeric" placeholder={d.firstTripNumber ? String(d.firstTripNumber - 1) : 'e.g. 1000'} value={last} onChange={(e) => setLast(e.target.value)} aria-label="The fleet's last trip number" />
              <Button type="button" size="sm" variant="secondary" loading={set.isPending} disabled={!last.trim() || set.isPending} onClick={submit}>
                Save
              </Button>
            </span>
          </Row>
        </div>
      ) : (
        <Bone className="h-24 rounded-lg" />
      )}
    </Panel>
  )
}

/** Orders: behind this switch until they are switched on. */
function OrdersPanel() {
  const q = useOrdersSetting()
  const set = useSetOrdersSetting()
  const on = q.data?.enabled ?? false
  return (
    <Panel title="Orders" description="Dispatch by TMS order number: an order holds the customers and the price, and the trips that move it belong to it. While this is off, Dispatch looks as before (every trip still gets an order underneath).">
      <Row label="Order screens">
        <Switch
          label={on ? 'On' : 'Off'}
          checked={on}
          disabled={!q.data || set.isPending}
          onCheckedChange={(v) => set.mutate(v, { onSuccess: (r) => toast.success(r.enabled ? 'Orders are on' : 'Orders are off'), onError: (e) => toast.error('Could not change it', { description: e.message }) })}
        />
      </Row>
    </Panel>
  )
}

