import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { DispatchForm, draftFromDispatch } from '~/components/domain/DispatchForm'
import { useDispatchPalette } from '~/components/domain/useDispatchPalette'
import { isFailed, LoadFailed, Loading, ReviewSkeleton } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useDispatch } from '~/lib/queries'

export const Route = createFileRoute('/dispatch/$dispatchId/edit')({ component: EditDispatch })

function EditDispatch() {
  const { dispatchId } = Route.useParams()
  const navigate = Route.useNavigate()
  const q = useDispatch(dispatchId)
  const d = q.data
  useDispatchPalette(d?.customer ?? null)

  return (
    <Page fill>
      <div className="flex flex-col gap-1.5">
        <Link to="/dispatch/$dispatchId" params={{ dispatchId }} className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
          <ArrowLeft className="size-4" /> {d ? `Trip ${d.number}` : 'Dispatch'}
        </Link>
        <PageHeader title={d ? `Edit trip ${d.number}` : 'Edit dispatch'} description="Changes to the rate, currency, places, port, driver or unit are kept in the edit history." />
      </div>
      {isFailed(q) ? (
        <LoadFailed query={q} what="this dispatch" record className="rounded-panel border border-line bg-surface" />
      ) : !d ? (
        <Loading label="Loading dispatch">
          <ReviewSkeleton />
        </Loading>
      ) : (
        <DispatchForm
          key={d.id}
          dispatchId={d.id}
          draftKey={`edit:${d.id}`}
          initial={draftFromDispatch(d)}
          locked={d.actual?.reviewStatus === 'approved'}
          onSaved={(saved) => {
            toast.success(`Trip ${saved.number} updated`)
            void navigate({ to: '/dispatch/$dispatchId', params: { dispatchId: d.id } })
          }}
          onCancel={() => void navigate({ to: '/dispatch/$dispatchId', params: { dispatchId: d.id } })}
        />
      )}
    </Page>
  )
}
