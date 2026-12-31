import { useNavigate } from '@tanstack/react-router'
import { Camera, FileUp, Keyboard } from 'lucide-react'
import { useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import type { DocType } from '@shared/types'
import { Button } from '@/registry/components/button/button'
import { Drawer, DrawerContent } from '@/registry/components/drawer/drawer'
import SegmentedControl from '@/registry/components/segmented-control/segmented-control'
import { useUpload } from '~/lib/queries'
import { cn } from '~/lib/utils'

/**
 * Capture: photo (drop, pick, or phone camera) or typing it in. The Telegram bot posts into the same endpoint.
 * Trip sheets take two photos (front, back); work orders typed in pick their paper template.
 */
export function UploadDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [docType, setDocType] = useState<DocType>('trip_sheet')
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const upload = useUpload()
  const navigate = useNavigate()

  const send = async (file: File | null, manual = false, opts: { back?: File | null; template?: string } = {}) => {
    try {
      const doc = await upload.mutateAsync({ docType, file, manual, back: opts.back, template: opts.template })
      onOpenChange(false)
      if (manual) {
        void navigate({ to: '/review/$documentId', params: { documentId: doc.id } })
      } else {
        toast.success('Photo received', { description: 'Extraction runs in the background. It will appear in the review queue in a moment.' })
        void navigate({ to: '/review' })
      }
    } catch (err) {
      toast.error('Upload failed', { description: err instanceof Error ? err.message : undefined })
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const [f, back] = e.dataTransfer.files
    if (f) void send(f, false, { back: docType === 'trip_sheet' ? back : null })
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title="Add a document" description="Photo from the office, or type it in." side="right" className="w-[min(28rem,100vw)]">
        <div className="space-y-5">
          <div>
            <p className="mb-1.5 text-xs font-medium text-fg-2">What is it?</p>
            <SegmentedControl
              label="Document type"
              value={docType}
              onValueChange={(v) => setDocType(v as DocType)}
              options={[
                { value: 'trip_sheet', label: 'Trip envelope' },
                { value: 'work_order', label: 'Work order' },
                { value: 'purchase_order', label: 'PO / receipt' },
              ]}
            />
            <p className="mt-1.5 text-xs text-fg-3">{docType === 'trip_sheet' ? 'Add both sides of the envelope: the front (trip, fuel) and the back (stops, trailers, expenses).' : 'Fuel costs come from the Petro-Pass report, not from photos.'}</p>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={cn('flex flex-col items-center gap-3 rounded-panel border-2 border-dashed p-8 text-center transition-colors', dragging ? 'border-accent bg-accent-subtle' : 'border-line-strong')}
          >
            <FileUp className="size-7 text-fg-3" />
            <div>
              <p className="font-medium text-fg">{docType === 'trip_sheet' ? 'Drop the front and back photos here' : 'Drop a photo or PDF here'}</p>
              <p className="text-xs text-fg-3">JPG, PNG, HEIC or PDF. Stored in R2; never in the database.</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => input.current?.click()} loading={upload.isPending}>
                Choose file
              </Button>
              <label className="inline-flex sm:hidden">
                <span className="sr-only">Take a photo</span>
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => e.target.files?.[0] && void send(e.target.files[0])} />
                <span className="inline-flex h-(--control-height-sm) items-center gap-1.5 rounded-control border border-line px-3 text-sm">
                  <Camera className="size-4" /> Camera
                </span>
              </label>
            </div>
            <input
              ref={input}
              type="file"
              accept="image/*,application/pdf"
              multiple={docType === 'trip_sheet'}
              className="hidden"
              onChange={(e) => {
                const [f, back] = e.target.files ?? []
                if (f) void send(f, false, { back: docType === 'trip_sheet' ? back : null })
                e.target.value = ''
              }}
            />
          </div>

          <div className="flex items-center gap-3 text-xs text-fg-3">
            <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
          </div>

          <div className="space-y-2">
            <p className="flex items-center gap-2 text-sm font-medium text-fg">
              <Keyboard className="size-4 text-fg-3" /> Type it in
            </p>
            <p className="text-xs text-fg-3">Opens an empty form with no photo. Always available, and it doesn't use a scan.</p>
            {docType === 'work_order' ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {[
                  { template: 'repair', title: 'Repair work order', sub: 'Truck sheet: vehicle, tasks, parts' },
                  { template: 'trailer_inspection', title: 'Trailer inspection', sub: 'Checklists, tread, brakes, PSI' },
                ].map((t) => (
                  <button key={t.template} type="button" onClick={() => void send(null, true, { template: t.template })} className="rounded-panel border border-line p-3 text-left hover:border-accent hover:bg-accent-subtle">
                    <span className="block text-sm font-medium text-fg">{t.title}</span>
                    <span className="block text-xs text-fg-3">{t.sub}</span>
                  </button>
                ))}
              </div>
            ) : (
              <button type="button" onClick={() => void send(null, true)} className="w-full rounded-panel border border-line p-3 text-left hover:border-accent hover:bg-accent-subtle">
                <span className="block text-sm font-medium text-fg">{docType === 'trip_sheet' ? 'Type in a trip sheet' : 'Type in a PO'}</span>
                <span className="block text-xs text-fg-3">{docType === 'trip_sheet' ? 'Trip, drivers, fill-ups, stops and expenses' : 'Supplier, amount, unit and payment'}</span>
              </button>
            )}
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
