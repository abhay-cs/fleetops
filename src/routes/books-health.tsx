import { createFileRoute, Link } from '@tanstack/react-router'
import { formatPercent } from '@shared/format'
import { Gauge } from '@/registry/components/gauge/gauge'
import { FlagChip } from '~/components/ops/FlagChip'
import { Page, PageHeader, Panel } from '~/components/ops/Page'
import { BarsSkeleton, Bone, isFailed, ListSkeleton, LoadFailed, Loading } from '~/components/ops/Loading'
import { useBooksHealth } from '~/lib/queries'

export const Route = createFileRoute('/books-health')({ component: BooksHealthPage })

const IMPORT_LABEL = { imported: 'Imported cleanly', needs_review: 'Imported, needs review', skipped: 'Skipped (blank or header rows)' }

/** Quality is a visible feature: how much of the books is verified, and what is still open. */
function BooksHealthPage() {
  const h = useBooksHealth()
  if (isFailed(h))
    return (
      <Page>
        <PageHeader title="Books health" description="Analytics only use approved rows. This page shows how much of the data is approved, and what's blocking the rest." />
        <Panel><LoadFailed query={h} what="books health" /></Panel>
      </Page>
    )
  const d = h.data
  const totalImport = d?.importRows.reduce((s, r) => s + r.count, 0) ?? 0

  return (
    <Page>
      <PageHeader title="Books health" description="Analytics only use approved rows. This page shows how much of the data is approved, and what's blocking the rest." />
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Verified" description="Approved share of work orders, filled POs and trip sheets">
          {d ? (
            <div className="flex flex-col items-center">
              <Gauge
                value={Math.round(d.verifiedShare * 100)}
                label="Verified"
                detail={`${d.openFlags} open flags`}
                thresholds={[
                  { from: 0, tone: 'danger', label: 'Low' },
                  { from: 85, tone: 'warning', label: 'Fair' },
                  { from: 95, tone: 'success', label: 'Healthy' },
                ]}
              />
            </div>
          ) : (
            <Loading label="Loading verified share">
              <div className="flex justify-center py-2"><Bone className="h-28 w-52 rounded-t-full rounded-b-none" /></div>
            </Loading>
          )}
        </Panel>
        <Panel className="lg:col-span-2" title="By record type">
          {!d && <Loading label="Loading record types"><BarsSkeleton rows={2} /></Loading>}
          <div className="space-y-4">
            {d?.byType.map((t) => {
              const total = t.approved + t.needsReview + t.draft
              const seg = (n: number) => `${(n / Math.max(1, total)) * 100}%`
              return (
                <div key={t.recordType}>
                  <div className="flex items-baseline justify-between text-[13px]">
                    <span className="font-medium">{t.label}</span>
                    <span className="text-xs text-fg-3 tabular">{t.note ? '' : `${formatPercent(t.approved / Math.max(1, total), 1)} approved · `}{total.toLocaleString()} rows</span>
                  </div>
                  {t.note && <p className="mt-0.5 text-xs text-fg-3">{t.note}</p>}
                  {!t.note && (
                    <>
                      <div className="mt-1.5 flex h-3 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${t.approved} approved, ${t.needsReview} need review, ${t.draft} draft`}>
                        <div className="bg-approved" style={{ width: seg(t.approved) }} />
                        <div className="bg-review" style={{ width: seg(t.needsReview) }} />
                        <div className="bg-draft" style={{ width: seg(t.draft) }} />
                      </div>
                      <div className="mt-1 flex gap-4 text-[11px] text-fg-2">
                        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-approved" /> {t.approved.toLocaleString()} approved</span>
                        <Link to={t.recordType === 'work_orders' ? '/work-orders' : t.recordType === 'trips' ? '/trips' : '/purchase-orders'} search={(prev) => ({ ...prev, status: 'needs_review' as const })} className="flex items-center gap-1 hover:text-accent">
                          <span className="size-2 rounded-full bg-review" /> {t.needsReview} need review
                        </Link>
                        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-draft" /> {t.draft} draft</span>
                      </div>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Open flags by rule" bodyClassName="p-0">
          {!d && <Loading label="Loading open flags"><ListSkeleton rows={4} numbered={false} /></Loading>}
          <table className="w-full text-[13px]">
            <tbody className="divide-y divide-line-subtle">
              {d?.flagsByRule.map((r) => (
                <tr key={r.rule}>
                  <td className="px-4 py-2"><FlagChip rule={r.rule} severity={r.severity} /></td>
                  <td className="num px-4 py-2 text-right">{r.open}</td>
                </tr>
              ))}
              {d && d.flagsByRule.length === 0 && (
                <tr><td className="px-4 py-6 text-center text-fg-3">No open flags.</td></tr>
              )}
            </tbody>
          </table>
        </Panel>
        <Panel title="Excel import" description="Every original row is kept in import_rows; clean tables are built on top.">
          {!d && <Loading label="Loading import summary"><BarsSkeleton rows={3} /></Loading>}
          <ul className="space-y-2">
            {d?.importRows.map((r) => (
              <li key={r.status} className="flex items-center gap-3 text-[13px]">
                <span className="flex-1">{IMPORT_LABEL[r.status]}</span>
                <span className="h-2 w-40 overflow-hidden rounded-full bg-muted">
                  <span className={r.status === 'imported' ? 'block h-full bg-approved' : r.status === 'needs_review' ? 'block h-full bg-review' : 'block h-full bg-draft'} style={{ width: `${(r.count / Math.max(1, totalImport)) * 100}%` }} />
                </span>
                <span className="num w-14 text-right">{r.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </Page>
  )
}
