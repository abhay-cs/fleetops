// Small pieces shared by the order screens.
import { Link } from '@tanstack/react-router'
import { ORDER_STATUS_LABEL } from '@shared/orders'
import type { OrderStatus } from '@shared/types'
import { Page, PageHeader } from '~/components/ops/Page'
import { toneClass } from '~/components/ops/StatusPill'
import { cn } from '~/lib/utils'

const TONE: Record<OrderStatus, keyof typeof toneClass> = { needs_trip: 'review', planned: 'draft', moving: 'info', sheets_in: 'info', final: 'approved' }

/** Worked out from the trips and their sheets (shared/orders.ts orderStatus), never typed. */
export function OrderStatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  return <span className={cn('inline-flex h-5 items-center rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap', toneClass[TONE[status]], className)}>{ORDER_STATUS_LABEL[status]}</span>
}

/** The order screens are behind a switch until they are switched on. */
export function OrdersOff() {
  return (
    <Page>
      <PageHeader title="Orders" description="Orders are switched off." />
      <p className="max-w-prose text-[13px] text-fg-2">
        Turn them on in{' '}
        <Link to="/settings" className="text-accent hover:underline">
          Settings → Orders
        </Link>
        . Dispatch keeps working as before while they’re off.
      </p>
    </Page>
  )
}
