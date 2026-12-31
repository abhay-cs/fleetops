import { Outlet, useRouterState } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Toaster } from 'sonner'
import { useLiveUpdates } from '~/lib/live'
import { useMe } from '~/lib/queries'
import { useTheme } from '~/lib/theme'
import { cn } from '~/lib/utils'
import { CommandPalette } from './CommandPalette'
import { PaletteScopeProvider } from './paletteScope'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { UploadDrawer } from './UploadDrawer'

const COLLAPSE_KEY = 'fleet-sidebar-collapsed'

export function AppShell() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [mobileNav, setMobileNav] = useState(false)
  const [search, setSearch] = useState(false)
  const [upload, setUpload] = useState(false)
  const { theme } = useTheme()
  const demo = useMe().data?.demo
  useLiveUpdates()
  const path = useRouterState({ select: (s) => s.location.pathname })

  useEffect(() => setMobileNav(false), [path])

  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1')
      } catch {
        /* per-viewer convenience only */
      }
      return !c
    })

  return (
    <PaletteScopeProvider>
      <div className="flex h-full bg-bg text-fg">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">
          Skip to content
        </a>
        <div className="hidden h-full shrink-0 lg:block">
          <Sidebar collapsed={collapsed} onToggle={toggle} />
        </div>
        {/* mobile nav */}
        <div className={cn('fixed inset-0 z-50 lg:hidden', mobileNav ? 'pointer-events-auto' : 'pointer-events-none')} aria-hidden={!mobileNav}>
          <div className={cn('absolute inset-0 bg-black/40 transition-opacity', mobileNav ? 'opacity-100' : 'opacity-0')} onClick={() => setMobileNav(false)} />
          <div className={cn('absolute inset-y-0 left-0 transition-transform duration-150 ease-(--ease-enter)', mobileNav ? 'translate-x-0' : '-translate-x-full')}>
            <Sidebar collapsed={false} onToggle={() => setMobileNav(false)} onNavigate={() => setMobileNav(false)} />
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar onMenu={() => setMobileNav(true)} onSearch={() => setSearch(true)} onUpload={() => setUpload(true)} />
          {demo && (
            <p className="shrink-0 border-b border-line bg-accent-subtle px-4 py-1.5 text-center text-xs text-fg-2">
              Live demo with made-up data. Look around freely; saving is turned off.{' '}
              <a href="https://github.com/abhay-cs/fleetops" className="font-medium text-accent hover:underline">Case study and code</a>
            </p>
          )}
          <main id="main" className="relative min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
        </div>

        <CommandPalette open={search} onOpenChange={setSearch} />
        <UploadDrawer open={upload} onOpenChange={setUpload} />
        <Toaster
          theme={theme}
          position="bottom-right"
          toastOptions={{
            style: {
              background: 'var(--surface-raised)',
              color: 'var(--foreground)',
              border: '1px solid var(--border)',
              boxShadow: 'var(--shadow-floating)',
              fontFamily: 'var(--font-body)',
            },
          }}
        />
      </div>
    </PaletteScopeProvider>
  )
}
