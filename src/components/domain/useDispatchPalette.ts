// Registers the Dispatch scope on ⌘K / Ctrl+K while a Dispatch page is mounted: customers, drivers, units, places,
// ports and past dispatches only, with "New dispatch" first. Strict: no global results inside Dispatch.
import { Building2, ClipboardList, Flag, MapPin, Package, Plus, Truck, User } from 'lucide-react'
import type { DispatchSearchHit } from '@shared/types'
import { usePaletteScope, type PaletteGroup, type PaletteItem, type PaletteScope } from '~/components/shell/paletteScope'
import { useDispatchSearch } from '~/lib/queries'

const HEADINGS: Record<DispatchSearchHit['type'], string> = {
  customer: 'Customers',
  driver: 'Drivers',
  unit: 'Units',
  location: 'Places',
  port: 'Ports of entry',
  dispatch: 'Past dispatches',
  order: 'Orders',
}
const ORDER: DispatchSearchHit['type'][] = ['order', 'customer', 'driver', 'unit', 'location', 'port', 'dispatch']

function useResults(q: string): { groups: PaletteGroup[]; loading: boolean } {
  const hits = useDispatchSearch(q)
  const data = q.trim() ? hits.data ?? [] : []
  const groups = ORDER.map((type) => ({
    heading: HEADINGS[type],
    items: data
      .filter((h) => h.type === type)
      .map((h): PaletteItem => ({ key: `${h.type}:${h.id}`, icon: h.type, label: h.label, sub: h.sub, target: { to: h.to, params: h.params, search: h.search } })),
  }))
  return { groups, loading: hits.isFetching }
}

const ICONS = { new: Plus, customer: Building2, driver: User, unit: Truck, location: MapPin, port: Flag, dispatch: ClipboardList, order: Package }

export function useDispatchPalette(customer?: { id: string; name: string } | null) {
  const scope: PaletteScope = {
    id: 'dispatch',
    label: 'Dispatch',
    placeholder: 'Customer, driver, unit, city, port or D-number…',
    icons: ICONS,
    actions: [
      {
        key: 'action:new',
        icon: 'new',
        label: customer ? `New dispatch for ${customer.name}` : 'New dispatch',
        target: { to: '/dispatch/new', search: customer ? { customer: customer.id } : undefined },
      },
    ],
    useResults,
  }
  usePaletteScope(scope)
}
