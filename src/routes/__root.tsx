import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Link, retainSearchParams } from '@tanstack/react-router'
import { AppShell } from '~/components/shell/AppShell'
import { GLOBAL_KEYS, globalSearchSchema, stripDefaultGlobals } from '~/lib/filters'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  validateSearch: globalSearchSchema,
  search: { middlewares: [stripDefaultGlobals, retainSearchParams([...GLOBAL_KEYS])] },
  component: AppShell,
  notFoundComponent: () => (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-10 text-center">
      <p className="text-lg font-semibold">Page not found</p>
      <Link to="/" className="text-sm text-accent hover:underline">
        Back to the dashboard
      </Link>
    </div>
  ),
})
