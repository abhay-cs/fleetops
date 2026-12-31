import { CheckCircle2, CircleAlert, History, Link2, Plus, RefreshCw, SkipForward } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { SamsaraMatch } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Panel } from '~/components/ops/Page'
import { UnitChip } from '~/components/ops/UnitChip'
import { useBootstrapUnits, useDecideMatch, useSamsaraBackfill, useSamsaraMatches, useSamsaraStatus, useSamsaraSync, useUnitOptions } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { ago } from './UnitTelematics'

const JOB_LABEL: Record<string, string> = {
  snapshot: 'Live snapshot (every 5 min)',
  daily_meters: 'Daily odometer & engine hours',
  fuel_energy: 'Fuel & energy report',
  assignments: 'Driver assignments',
  ifta: 'Province / state km (IFTA)',
  matches: 'Vehicle list',
  backfill_month: 'History backfill',
}
const RULE_LABEL: Record<SamsaraMatch['rule'], string> = { linked: 'linked', vin: 'VIN match', plate: 'plate match', name: 'name match', none: 'no match' }

export function SamsaraSettings() {
  const status = useSamsaraStatus()
  const sync = useSamsaraSync()
  const backfill = useSamsaraBackfill()
  const s = status.data

  const run = (job: string, label: string) =>
    sync.mutate(job, { onSuccess: (r) => toast.success(`${label} done`, { description: `${r.rows} rows` }), onError: (e) => toast.error(`${label} failed`, { description: e.message }) })

  return (
    <>
      <Panel
        title="Samsara"
        description="ELD telematics: odometer, engine hours, fuel, km by province/state, driver log-ins, GPS routes (read-only token)"
        action={
          s && (
            <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', s.configured ? 'bg-approved-bg text-approved' : 'bg-review-bg text-review')}>
              {s.configured ? <CheckCircle2 className="size-3" /> : <CircleAlert className="size-3" />}
              {s.configured ? `Connected · ${s.region ?? '?'} region` : 'Not configured'}
            </span>
          )
        }
      >
        {!s ? (
          <div className="h-24 animate-pulse rounded bg-muted" />
        ) : !s.configured ? (
          <div className="space-y-2 text-[13px] text-fg-2">
            <p>Add the token locally in <code className="rounded bg-muted px-1">.dev.vars</code> and run <code className="rounded bg-muted px-1">node scripts/samsara-probe.ts</code>. It finds the region and checks the token's scopes.</p>
            <p>In production: <code className="rounded bg-muted px-1">wrangler secret put SAMSARA_API_TOKEN</code> and set <code className="rounded bg-muted px-1">SAMSARA_BASE_URL</code>.</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-4">
              <div><p className="text-[11px] text-fg-3">API</p><p className="truncate">{s.baseUrl?.replace('https://', '')}</p></div>
              <div><p className="text-[11px] text-fg-3">Linked units</p><p className="num">{s.linkedUnits}</p></div>
              <div><p className="text-[11px] text-fg-3">Waiting to link</p><p className={cn('num', s.pendingMatches && 'text-review')}>{s.pendingMatches}</p></div>
              <div><p className="text-[11px] text-fg-3">GPS history</p><p>Pulled on demand, not stored</p></div>
            </div>
            <div className="overflow-hidden rounded-lg border border-line">
              <table className="w-full text-[12.5px]">
                <thead className="bg-muted text-left text-[11px] font-semibold text-fg-2 uppercase">
                  <tr><th className="px-3 py-1.5">Job</th><th className="px-3 py-1.5">Last run</th><th className="px-3 py-1.5 text-right">Rows</th><th className="px-3 py-1.5">Status</th></tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {s.runs.map((r) => (
                    <tr key={r.job}>
                      <td className="px-3 py-1.5">{JOB_LABEL[r.job] ?? r.job}</td>
                      <td className="px-3 py-1.5 text-fg-2">{ago(r.finishedAt ?? r.startedAt)}</td>
                      <td className="num px-3 py-1.5 text-right">{r.rows.toLocaleString()}</td>
                      <td className={cn('px-3 py-1.5', r.status === 'ok' ? 'text-approved' : r.status === 'error' ? 'text-error' : 'text-fg-2')} title={r.error ?? undefined}>
                        {r.status === 'error' ? `error: ${r.error?.slice(0, 60)}` : r.status}
                      </td>
                    </tr>
                  ))}
                  {!s.runs.length && <tr><td colSpan={4} className="px-3 py-4 text-center text-fg-3">No sync has run yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={sync.isPending} onClick={() => run('snapshot', 'Live snapshot')}><RefreshCw className="size-4" /> Refresh live data</Button>
              <Button size="sm" variant="secondary" loading={sync.isPending} onClick={() => run('daily', 'Daily sync')}><RefreshCw className="size-4" /> Run daily sync</Button>
              <Button
                size="sm"
                variant="ghost"
                loading={backfill.isPending}
                onClick={() => backfill.mutate(12, { onSuccess: (r) => toast.success(`Backfill queued: ${r.queued} months`, { description: 'Runs in the background; check the job list for progress.' }), onError: (e) => toast.error(e.message) })}
              >
                <History className="size-4" /> Backfill 12 months
              </Button>
            </div>
          </div>
        )}
      </Panel>
      {s?.configured && <MatchTable />}
    </>
  )
}

function MatchTable() {
  const matches = useSamsaraMatches()
  const units = useUnitOptions()
  const decide = useDecideMatch()
  const bootstrap = useBootstrapUnits()
  const unmatched = (matches.data ?? []).filter((m) => m.status === 'pending' && !m.proposedUnit).length
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [showAll, setShowAll] = useState(false)
  const rows = (matches.data ?? []).filter((m) => showAll || m.status === 'pending')

  const act = (m: SamsaraMatch, body: { action: 'confirm' | 'skip' | 'create'; unitId?: string; unitNumber?: string; kind?: 'truck' | 'trailer' }, msg: string) =>
    decide.mutate({ vehicleId: m.samsaraVehicleId, ...body }, { onSuccess: () => toast.success(msg), onError: (e) => toast.error(e.message) })

  return (
    <Panel
      title="Link Samsara vehicles to units"
      description="Suggested by VIN, then plate, then name. Nothing links until you confirm."
      action={
        <span className="flex items-center gap-3">
          {unmatched > 0 && (
            <Button
              size="sm"
              variant="secondary"
              loading={bootstrap.isPending}
              title="Before the Excel import: create a unit for each unmatched vehicle, named as in Samsara"
              onClick={() => bootstrap.mutate(undefined, { onSuccess: (r) => toast.success(`${r.created} units created from Samsara`, { description: 'The Excel import will reconcile them by VIN.' }), onError: (e) => toast.error(e.message) })}
            >
              <Plus className="size-4" /> Create {unmatched} units from Samsara
            </Button>
          )}
          <button type="button" className="text-xs text-accent hover:underline" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show only pending' : `Show all (${matches.data?.length ?? 0})`}
          </button>
        </span>
      }
      bodyClassName="p-0"
    >
      {!matches.data ? (
        <div className="m-4 h-24 animate-pulse rounded bg-muted" />
      ) : !rows.length ? (
        <p className="px-4 py-6 text-center text-sm text-fg-3">Every Samsara vehicle is linked or skipped.</p>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {rows.map((m) => {
            const picked = choice[m.samsaraVehicleId] ?? m.proposedUnit?.id ?? ''
            return (
              <li key={m.samsaraVehicleId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-[13px]">
                <div className="min-w-48 flex-1">
                  <p className="font-medium">{m.samsaraName ?? m.samsaraVehicleId}</p>
                  <p className="text-[11.5px] text-fg-3">
                    {[m.modelYear, m.make, m.model].filter(Boolean).join(' ')}
                    {m.vin && <span className="num"> · VIN …{m.vin.slice(-6)}</span>}
                    {m.plate && <span className="num"> · {m.plate}</span>}
                  </p>
                </div>
                <span className={cn('rounded-full px-1.5 py-0.5 text-[11px]', m.rule === 'none' ? 'bg-draft-bg text-draft' : m.rule === 'vin' || m.rule === 'linked' ? 'bg-approved-bg text-approved' : 'bg-review-bg text-review')}>{RULE_LABEL[m.rule]}</span>
                {m.status === 'pending' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Unit for ${m.samsaraName ?? m.samsaraVehicleId}`}
                      value={picked}
                      onChange={(e) => setChoice((c) => ({ ...c, [m.samsaraVehicleId]: e.target.value }))}
                      className="h-8 rounded-control border border-line bg-surface px-2 text-[12.5px]"
                    >
                      <option value="">Pick a unit…</option>
                      {(units.data ?? []).filter((u) => u.status === 'active').map((u) => (
                        <option key={u.id} value={u.id}>{u.unitNumber} · {u.kind}</option>
                      ))}
                    </select>
                    <Button size="sm" disabled={!picked} onClick={() => act(m, { action: 'confirm', unitId: picked }, 'Linked')}><Link2 className="size-4" /> Link</Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        const unitNumber = window.prompt('Unit number for this vehicle (as the office writes it):', (m.samsaraName ?? '').match(/[A-Z]?\d{2,5}/i)?.[0] ?? '')
                        if (unitNumber?.trim()) act(m, { action: 'create', unitNumber: unitNumber.trim(), kind: 'truck' }, `Unit ${unitNumber.trim()} created and linked`)
                      }}
                    >
                      <Plus className="size-4" /> New unit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => act(m, { action: 'skip' }, 'Skipped')}><SkipForward className="size-4" /> Skip</Button>
                  </div>
                ) : (
                  <span className="flex items-center gap-2 text-xs text-fg-2">{m.proposedUnit && <UnitChip unit={m.proposedUnit} />} {m.status}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}
