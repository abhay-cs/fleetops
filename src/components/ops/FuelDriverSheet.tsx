import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { buildDriverPdf, buildDriverSheet, formatDriverSheet, type DriverCall, type FuelPriceStop } from '@shared/fuelPrices'
import { Button } from '@/registry/components/button/button'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { cn } from '~/lib/utils'

const CALL_LABEL: Record<DriverCall, string> = { go: 'Go', ok: 'Ok', avoid: 'Avoid' }

export function FuelDriverSheet({
  open,
  onOpenChange,
  stops,
  productLabel,
  fxRateMicro,
  onShowAll,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  stops: FuelPriceStop[]
  productLabel: string
  fxRateMicro: number | null
  onShowAll: () => void
}) {
  const sheet = useMemo(() => buildDriverSheet(stops, { productLabel, fxRateMicro }), [fxRateMicro, productLabel, stops])
  const text = useMemo(() => formatDriverSheet(sheet), [sheet])
  const empty = sheet.groups.length === 0
  const [downloading, setDownloading] = useState(false)

  const download = async () => {
    setDownloading(true)
    try {
      const { downloadDriverPdf } = await import('./driverSheetPdf')
      await downloadDriverPdf(buildDriverPdf(stops, { productLabel }))
    } catch {
      toast.error('Could not make the PDF')
    } finally {
      setDownloading(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Copied.')
    } catch {
      toast.error('Could not copy the list')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Share with drivers" description="Pinned stops for this list. Download the PDF for drivers, or copy the text into a message." style={{ width: 'min(40rem, calc(100vw - 2rem))' }}>
        {empty ? (
          <EmptyState
            className="mt-2"
            title="Pin the stops drivers use"
            description="The sheet is the pinned Go and Avoid list. Nothing is pinned on this list yet."
            action={
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onOpenChange(false)
                  onShowAll()
                }}
              >
                Show all stops
              </Button>
            }
          />
        ) : (
          <article aria-label="Where to fuel" className="mt-3">
            <h2 className="text-lg font-medium text-fg">{sheet.title}</h2>
            <p className="mt-1 text-sm text-fg-2">{sheet.subtitle}</p>
            {sheet.groups.map((group) => (
              <section key={group.heading} className="mt-4">
                <h3 className="text-xs font-medium tracking-wide text-fg-3 uppercase">{group.heading}</h3>
                <ul>
                  {group.lines.map((line) => (
                    <li key={`${group.heading}-${line.call}-${line.name}`} className="flex items-baseline gap-3 border-t border-line-subtle py-2">
                      <span
                        className={cn(
                          'inline-flex h-6 w-16 shrink-0 items-center justify-center rounded-full text-xs font-medium',
                          line.call === 'go' && 'bg-approved-bg text-approved',
                          line.call === 'avoid' && 'bg-error-bg text-error',
                          line.call === 'ok' && 'bg-muted text-fg-2',
                        )}
                      >
                        {CALL_LABEL[line.call]}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{line.name}</span>
                        {line.city && <span className="block truncate text-xs text-fg-3">{line.city}</span>}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="num block text-sm">{line.price}</span>
                        {line.extra && <span className="num block text-xs text-fg-3">{line.extra}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <p className="mt-4 text-sm text-fg-3">{sheet.footer}</p>
          </article>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button type="button" variant="secondary" size="sm" disabled={empty} onClick={() => void copy()}>
            Copy text
          </Button>
          <Button type="button" size="sm" disabled={empty || downloading} onClick={() => void download()}>
            {downloading ? 'Making PDF…' : 'Download PDF'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
