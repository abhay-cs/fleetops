import { Link } from '@tanstack/react-router'
import {
  BadgeDollarSign,
  BarChart3,
  Building2,
  ClipboardList,
  FileCheck2,
  Fuel,
  HeartPulse,
  LayoutDashboard,
  MapPinned,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Route,
  Settings,
  Truck,
  Users,
  Wrench,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { useDocuments } from '~/lib/queries'
import { cn } from '~/lib/utils'

interface NavItem {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  badge?: 'review'
}

const SECTIONS: { title?: string; items: NavItem[] }[] = [
  {
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard },
      { to: '/review', label: 'Review queue', icon: FileCheck2, badge: 'review' },
    ],
  },
  {
    title: 'Records',
    items: [
      { to: '/dispatch', label: 'Dispatch', icon: MapPinned },
      { to: '/trips', label: 'Trip sheets', icon: Route },
      { to: '/fuel', label: 'Fuel', icon: Fuel },
      { to: '/fuel-prices', label: 'Fuel prices', icon: BadgeDollarSign },
      { to: '/work-orders', label: 'Work orders', icon: ClipboardList },
      { to: '/purchase-orders', label: 'Purchase orders', icon: Receipt },
      { to: '/units', label: 'Units', icon: Truck },
      { to: '/drivers', label: 'Drivers', icon: Users },
      { to: '/mechanics', label: 'Mechanics', icon: Wrench },
      { to: '/vendors', label: 'Vendors', icon: Building2 },
    ],
  },
  {
    title: 'Insight',
    items: [
      { to: '/analytics', label: 'Fleet analytics', icon: BarChart3 },
      { to: '/books-health', label: 'Books health', icon: HeartPulse },
    ],
  },
]

export function Sidebar({ collapsed, onToggle, onNavigate }: { collapsed: boolean; onToggle: () => void; onNavigate?: () => void }) {
  const queue = useDocuments('needs_review')
  const reviewCount = queue.data?.length ?? 0

  const item = (it: NavItem) => (
    <Link
      key={it.to}
      to={it.to}
      onClick={onNavigate}
      activeOptions={{ exact: it.to === '/', includeSearch: false }}
      className={cn(
        'group relative flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium text-fg-2 transition-colors duration-100 hover:bg-muted hover:text-fg',
        'data-[status=active]:bg-accent-subtle data-[status=active]:text-accent',
        collapsed && 'justify-center px-0',
      )}
      title={collapsed ? it.label : undefined}
    >
      <it.icon className="size-4 shrink-0" />
      {!collapsed && <span className="truncate">{it.label}</span>}
      {it.badge === 'review' && reviewCount > 0 && (
        <span
          className={cn(
            'rounded-full bg-review-bg px-1.5 text-[11px] leading-5 font-semibold text-review tabular',
            collapsed ? 'absolute -top-1 -right-1 px-1 text-[10px] leading-4' : 'ml-auto',
          )}
          aria-label={`${reviewCount} waiting`}
        >
          {reviewCount}
        </span>
      )}
    </Link>
  )

  return (
    <nav aria-label="Main" className={cn('flex h-full flex-col border-r border-line bg-sidebar', collapsed ? 'w-14' : 'w-56')}>
      <Link
        to="/"
        onClick={onNavigate}
        className={cn('flex shrink-0 items-center', collapsed ? 'h-13 justify-center border-b border-line' : 'justify-center px-4 pt-4 pb-2')}
        aria-label="Example Transport: dashboard"
      >
        {collapsed ? (
          <img src="/logo.svg" alt="" className="size-6" />
        ) : (
          <span className="flex w-full items-center gap-2 text-[15px] font-semibold text-fg"><img src="/logo.svg" alt="" className="size-6" />Fleet Ops</span>
        )}
      </Link>
      <div className="flex-1 space-y-4 overflow-y-auto p-2">
        {SECTIONS.map((s, i) => (
          <div key={i} className="space-y-0.5">
            {s.title && !collapsed && <p className="px-2 pb-1 text-[10.5px] font-semibold tracking-wider text-fg-3 uppercase">{s.title}</p>}
            {s.title && collapsed && <div className="mx-3 mb-1 border-t border-line" />}
            {s.items.map(item)}
          </div>
        ))}
      </div>
      <div className="space-y-0.5 border-t border-line p-2">
        {item({ to: '/settings', label: 'Settings', icon: Settings })}
        <button
          type="button"
          onClick={onToggle}
          className={cn('hidden h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[13px] text-fg-3 hover:bg-muted hover:text-fg lg:flex', collapsed && 'justify-center px-0')}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          {!collapsed && 'Collapse'}
        </button>
      </div>
    </nav>
  )
}
