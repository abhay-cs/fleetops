import { Hourglass } from 'lucide-react'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { cn } from '~/lib/utils'

/** A part of the app that is planned but not built yet (Live mode only; see src/lib/comingSoon.ts). Not an error. */
export function ComingSoon({ title = 'Coming soon', children, className }: { title?: string; children: string; className?: string }) {
  return <EmptyState className={cn('fleet-reveal', className)} icon={<Hourglass />} title={title} description={children} />
}
