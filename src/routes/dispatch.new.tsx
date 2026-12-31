import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import type { Dispatch } from '@shared/types'
import { DispatchForm, emptyDraft } from '~/components/domain/DispatchForm'
import { useDispatchPalette } from '~/components/domain/useDispatchPalette'
import { Page, PageHeader } from '~/components/ops/Page'
import { useCustomers } from '~/lib/queries'

// Prefills: customer (from the home page / "Save and add another"), origin (from "Add next trip": the previous
// destination), destination + port (from a lane).
const search = z.object({
  customer: z.string().optional().catch(undefined),
  origin: z.string().optional().catch(undefined),
  destination: z.string().optional().catch(undefined),
  port: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/dispatch/new')({ validateSearch: search, component: NewDispatch })

function NewDispatch() {
  const s = Route.useSearch()
  const navigate = Route.useNavigate()
  const customers = useCustomers()
  const customer = customers.data?.find((c) => c.id === s.customer) ?? null
  useDispatchPalette(customer)
  // A fresh form (and draft slot) per prefill, so "Save and add another" starts clean.
  const [round, setRound] = useState(0)
  const prefillKey = `new:${s.customer ?? ''}:${s.origin ?? ''}:${s.destination ?? ''}:${s.port ?? ''}`

  const onSaved = (d: Dispatch, { again }: { again: boolean }) => {
    const next = { customer: d.customer.id, origin: d.destination.id }
    if (again) {
      toast.success(`Trip ${d.number} saved`, { description: 'Same customer, ready for the next one.' })
      void navigate({ to: '/dispatch/new', search: { customer: d.customer.id }, replace: true })
      setRound((r) => r + 1)
      return
    }
    toast.success(`Trip ${d.number} saved`, {
      description: `${d.customer.name} · ${d.origin.city} → ${d.destination.city}`,
      action: { label: 'Add next trip', onClick: () => void navigate({ to: '/dispatch/new', search: next }) },
    })
    void navigate({ to: '/dispatch/$dispatchId', params: { dispatchId: d.id } })
  }

  return (
    <Page fill>
      <div className="flex flex-col gap-1.5">
        <Link to="/dispatch" search={s.customer ? { customer: s.customer } : {}} className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
          <ArrowLeft className="size-4" /> {customer ? customer.name : 'Dispatch'}
        </Link>
        <PageHeader title="New dispatch" description="One customer, one origin → destination, one rate. The route, distance and past rates update as you fill in the form." />
      </div>
      <DispatchForm
        key={`${prefillKey}:${round}`}
        draftKey={prefillKey}
        initial={emptyDraft({
          customerId: s.customer ?? null,
          originId: s.origin ?? null,
          destinationId: s.destination ?? null,
          portId: s.port ?? null,
          currency: customer?.defaultCurrency ?? 'CAD',
        })}
        onSaved={onSaved}
        onCancel={() => void navigate({ to: '/dispatch', search: s.customer ? { customer: s.customer } : {} })}
      />
    </Page>
  )
}
