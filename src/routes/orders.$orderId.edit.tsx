import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { OrderForm } from '~/components/domain/OrderForm'
import { isFailed, LoadFailed, Loading, ProfileSkeleton } from '~/components/ops/Loading'
import { Page, PageHeader } from '~/components/ops/Page'
import { useOrder } from '~/lib/queries'

export const Route = createFileRoute('/orders/$orderId/edit')({ component: EditOrder })

function EditOrder() {
  const { orderId } = Route.useParams()
  const navigate = Route.useNavigate()
  const q = useOrder(orderId)
  const back = () => void navigate({ to: '/orders/$orderId', params: { orderId } })
  return (
    <Page>
      <div className="flex flex-col gap-1.5">
        <Link to="/orders/$orderId" params={{ orderId }} className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
          <ArrowLeft className="size-4" /> Order {q.data?.number ?? ''}
        </Link>
        <PageHeader title="Edit order" description="Changing a price re-shares it across the trips and updates their earnings. Every change is in the order’s history." />
      </div>
      <div>
        {isFailed(q) ? (
          <LoadFailed query={q} what="this order" record />
        ) : !q.data ? (
          <Loading label="Loading order">
            <ProfileSkeleton />
          </Loading>
        ) : (
          <OrderForm
            order={q.data}
            onSaved={(o) => {
              toast.success(`Order ${o.number} saved`)
              back()
            }}
            onCancel={back}
          />
        )}
      </div>
    </Page>
  )
}
