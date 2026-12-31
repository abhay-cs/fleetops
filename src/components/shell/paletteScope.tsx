// Context-aware ⌘K. A page registers a scope while it is mounted; the one palette (CommandPalette) then searches only
// that scope. No scope registered → the palette behaves as the global search.
import { createContext, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'

/** Where a result goes. Serializable, so recents can be stored. */
export interface PaletteTarget {
  to: string
  params?: Record<string, string>
  search?: Record<string, string>
}

export interface PaletteItem {
  key: string
  /** Icon name from the scope's `icons` map (strings survive localStorage). */
  icon: string
  label: string
  sub?: string
  target: PaletteTarget
}

export interface PaletteGroup {
  heading: string
  items: PaletteItem[]
}

export interface PaletteScope {
  id: string
  /** Shown as a chip in the input ("Dispatch"). */
  label: string
  placeholder: string
  icons: Record<string, ComponentType<{ className?: string }>>
  /** Always listed first. */
  actions: PaletteItem[]
  /** A hook: runs inside the palette while it is open. */
  useResults: (q: string) => { groups: PaletteGroup[]; loading: boolean }
}

const Ctx = createContext<{ scope: PaletteScope | null; set: (s: PaletteScope | null) => void } | null>(null)

export function PaletteScopeProvider({ children }: { children: ReactNode }) {
  const [scope, set] = useState<PaletteScope | null>(null)
  return <Ctx.Provider value={{ scope, set }}>{children}</Ctx.Provider>
}

export function useActivePaletteScope(): PaletteScope | null {
  return useContext(Ctx)?.scope ?? null
}

/** Register `scope` while the calling page is mounted. Actions may change between renders (e.g. the customer). */
export function usePaletteScope(scope: PaletteScope) {
  const ctx = useContext(Ctx)
  const latest = useRef(scope)
  latest.current = scope
  const set = ctx?.set
  const actionsKey = JSON.stringify(scope.actions.map((a) => a.target))
  useEffect(() => {
    if (!set) return
    set(latest.current)
    return () => set(null)
  }, [set, scope.id, actionsKey])
}

// ---------------------------------------------------------------- recents (per scope, per viewer)

const MAX_RECENTS = 6
const recentsKey = (scopeId: string) => `fleet-palette-recents:${scopeId}`

export function readRecents(scopeId: string): PaletteItem[] {
  try {
    const raw = localStorage.getItem(recentsKey(scopeId))
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? (parsed as PaletteItem[]).slice(0, MAX_RECENTS) : []
  } catch {
    return []
  }
}

export function pushRecent(scopeId: string, item: PaletteItem) {
  try {
    const next = [item, ...readRecents(scopeId).filter((r) => r.key !== item.key)].slice(0, MAX_RECENTS)
    localStorage.setItem(recentsKey(scopeId), JSON.stringify(next))
  } catch {
    /* per-viewer convenience only */
  }
}
