import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { OrdersOff } from '~/components/domain/OrderBits'
import { OrderForm } from '~/components/domain/OrderForm'
import { Page, PageHeader } from '~/components/ops/Page'
import { useOrdersSetting } from '~/lib/queries'

export const Route = createFileRoute('/orders/new')({ component: NewOrder })

function NewOrder() {
  const navigate = Route.useNavigate()
  const setting = useOrdersSetting()
  if (setting.data && !setting.data.enabled) return <OrdersOff />
  return (
    <Page>
      <div className="flex flex-col gap-1.5">
        <Link to="/orders" className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-2 hover:text-accent">
          <ArrowLeft className="size-4" /> Orders
        </Link>
        <PageHeader title="New order" description="Copy it from TMS: the order number, where it goes, and who pays what. Trips are added next." />
      </div>
      <div>
        <OrderForm
          onSaved={(o) => {
            toast.success(`Order ${o.number} saved`, { description: 'Now add the trips that move it.' })
            void navigate({ to: '/orders/$orderId', params: { orderId: o.id }, search: { add: 'end' } })
          }}
          onCancel={() => void navigate({ to: '/orders' })}
        />
      </div>
    </Page>
  )
}
