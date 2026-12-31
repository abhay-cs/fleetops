import { Command } from 'cmdk'
import { Building2, Check, ChevronsUpDown, Loader2, MapPin, Plus, Search } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { similarity } from '@shared/match'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/components/popover/popover'
import { inputCls } from '~/components/domain/ReviewField'
import { cn } from '~/lib/utils'

export interface EntityOption {
  value: string
  label: string
  sub?: string
  /** Extra text the filter matches (city, address, aliases). */
  keywords?: string[]
  /** Remote options only: picking it searches again with better text (RemoteOptions.refine) instead of choosing it. */
  refine?: boolean
}

export interface EntityGroup {
  heading: string
  options: EntityOption[]
}

/** Remote options (e.g. address search) are already matched by their provider; they rank below saved ones. */
const REMOTE_PREFIX = 'remote:'
/** The "search wider" row; ranks below every other remote option. */
const MORE_VALUE = `${REMOTE_PREFIX}__more__`

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

/** A typed word matches when it appears as-is, or (5+ letters) is one slip from a word ("milwakee" → Milwaukee). */
function wordMatches(term: string, hay: string, hayWords: string[]): boolean {
  if (hay.includes(term)) return true
  if (term.length < 5) return false
  return hayWords.some((w) => similarity(term.toUpperCase(), w.slice(0, term.length + 1).toUpperCase()) >= 0.8)
}

/**
 * Every typed word must match the option's label or keywords, allowing a small typo in longer words but no loose
 * letter-skipping ("fargo" must not match Kansas City). Options whose label starts with the first word rank first.
 */
function wordFilter(value: string, search: string, keywords?: string[]): number {
  if (value === MORE_VALUE) return 0.1
  if (value.startsWith(REMOTE_PREFIX)) return 0.4
  const terms = fold(search).split(/\s+/).filter(Boolean)
  if (!terms.length) return 1
  const hay = fold((keywords ?? []).join(' '))
  const hayWords = hay.split(/[\s,]+/).filter(Boolean)
  if (!terms.every((t) => wordMatches(t, hay, hayWords))) return 0
  return hay.startsWith(terms[0]!) ? 1 : 0.5
}

export interface RemoteOptions {
  heading: string
  /** A hook, called while the list is open: options for what was typed. */
  useOptions: (query: string) => { options: EntityOption[]; loading: boolean; error: string | null }
  onPick: (option: EntityOption) => void
  /** Options marked `refine` get their own group; picking one replaces the typed text with what `search` returns. */
  refine?: { heading: string; busy: string; search: (option: EntityOption) => Promise<string> }
  /** A last row that runs a wider search for the typed text; its results (all `refine` options) replace the list. */
  more?: { label: (query: string) => string; heading: string; busy: string; empty: string; search: (query: string) => Promise<EntityOption[]> }
  /** Shown under the group, e.g. the provider's attribution. */
  footer?: ReactNode
}

function RemoteGroup({
  remote,
  query,
  onPicked,
  onQuery,
  highlighted,
  onHighlight,
}: {
  remote: RemoteOptions
  query: string
  onPicked: () => void
  onQuery: (q: string) => void
  highlighted: string
  onHighlight: (v: string) => void
}) {
  const { options: suggested, loading, error: suggestError } = remote.useOptions(query)
  // The wider search belongs to the text it was run for; typing on goes back to the suggestions.
  const [wide, setWide] = useState<{ query: string; options: EntityOption[] | null; error: string | null } | null>(null)
  const wideNow = wide?.query === query ? wide : null
  const wideResults = wideNow?.options ?? null
  const all = wideResults ?? suggested
  const searchError = wideNow?.error ?? (wideResults ? null : suggestError)
  const wideBusy = !!wideNow && !wideNow.options && !wideNow.error
  const showMore = !!remote.more && !wideResults && !wideBusy
  const picks = all.filter((o) => !o.refine)
  const refines = remote.refine ? all.filter((o) => o.refine) : []
  const options = [...picks, ...refines]
  // The text a refine was started from: typing something else meanwhile abandons it (and clears its error).
  const [refining, setRefining] = useState<{ query: string; error: string | null } | null>(null)
  const refineNow = refining?.query === query ? refining : null
  const busy = !!refineNow && !refineNow.error
  const error = searchError ?? refineNow?.error ?? null
  const queryRef = useRef<string | null>(query)
  queryRef.current = query
  useEffect(() => () => void (queryRef.current = null), [])
  const refine = async (o: EntityOption) => {
    if (busy) return
    setRefining({ query, error: null })
    try {
      const next = await remote.refine!.search(o)
      if (queryRef.current !== query) return
      setRefining(null)
      onQuery(next)
    } catch (err) {
      if (queryRef.current === query) setRefining({ query, error: err instanceof Error ? err.message : 'Try again in a moment.' })
    }
  }
  // Results arrive after typing stops; when nothing else matched, highlight the first so Enter picks it.
  const first = options[0] ? `${REMOTE_PREFIX}${options[0].value}` : showMore && !loading && query.trim().length >= 3 ? MORE_VALUE : ''
  const lastFirst = useRef('')
  useEffect(() => {
    // cmdk can keep the value of a saved place that the new text filtered out; treat that as nothing highlighted.
    const visible = !!highlighted && !!document.querySelector('[cmdk-item][data-selected="true"]')
    // While results load, the "search wider" row can be the only one, so cmdk highlights it: move on to the first result
    // when it arrives. Only then, so a person can still arrow down to that row.
    const arrived = first !== lastFirst.current && highlighted === MORE_VALUE
    lastFirst.current = first
    if (first && (!visible || arrived)) onHighlight(first)
  }, [first, highlighted, onHighlight])
  if (query.trim().length < 3) return null
  // Status lines and the footer sit outside the group: cmdk re-sorts a group's items and would push them to the top.
  const searchWider = async () => {
    setWide({ query, options: null, error: null })
    try {
      const found = await remote.more!.search(query.trim())
      setWide((w) => (w?.query === query ? { query, options: found, error: null } : w))
    } catch (err) {
      setWide((w) => (w?.query === query ? { query, options: null, error: err instanceof Error ? err.message : 'Try again in a moment.' } : w))
    }
  }
  const item = (o: EntityOption) => (
    <Command.Item
      key={o.value}
      value={`${REMOTE_PREFIX}${o.value}`}
      forceMount
      onSelect={() => {
        if (o.refine) return void refine(o)
        onPicked()
        remote.onPick(o)
      }}
      className={ITEM_CLS}
    >
      {o.refine ? <Building2 className="size-3.5 shrink-0 text-fg-3" aria-hidden /> : <MapPin className="size-3.5 shrink-0 text-fg-3" aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{o.label}</span>
        {o.sub && <span className="block truncate text-[11.5px] text-fg-3">{o.sub}</span>}
      </span>
    </Command.Item>
  )
  return (
    <>
      {picks.length > 0 && (
        <Command.Group heading={remote.heading} forceMount className={GROUP_CLS}>
          {picks.map(item)}
        </Command.Group>
      )}
      {refines.length > 0 && (
        <Command.Group heading={wideResults ? remote.more!.heading : remote.refine!.heading} forceMount className={GROUP_CLS}>
          {refines.map(item)}
        </Command.Group>
      )}
      {(busy || wideBusy) && (
        <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-[12.5px] text-fg-3">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> {busy ? remote.refine!.busy : remote.more!.busy}
        </div>
      )}
      {loading && !wideNow && !options.length && (
        <div className="flex items-center gap-2 px-2 py-1.5 text-[12.5px] text-fg-3">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Searching addresses…
        </div>
      )}
      {!loading && !error && !wideBusy && !options.length && <div className="px-2 py-1.5 text-[12.5px] text-fg-3">{wideResults ? remote.more!.empty : 'No addresses found. Try the street and city.'}</div>}
      {error && <div className="px-2 py-1.5 text-[12.5px] text-fg-3">{error}</div>}
      {showMore && (
        <Command.Group forceMount>
          <Command.Item value={MORE_VALUE} forceMount onSelect={() => void searchWider()} className={cn(ITEM_CLS, 'font-medium text-accent')}>
            <Search className="size-3.5 shrink-0" aria-hidden /> <span className="min-w-0 truncate">{remote.more!.label(query.trim())}</span>
          </Command.Item>
        </Command.Group>
      )}
    </>
  )
}

const GROUP_CLS =
  '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-3 [&_[cmdk-group-heading]]:uppercase'
const ITEM_CLS = 'flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] data-[selected=true]:bg-accent-subtle data-[selected=true]:text-accent'

/**
 * Grouped search-as-you-type picker with an optional "+ New…" row (Arc Popover + cmdk, the palette's parts). Arc's
 * Combobox has no groups or create action, and Arc source stays close to upstream, so this lives in ops.
 * Typing on the closed trigger opens it with that text, so the form can be filled from the keyboard in order.
 */
export function EntityPicker({
  id,
  value,
  selectedLabel,
  groups,
  onChange,
  placeholder = 'Search…',
  create,
  remote,
  emptyText = 'No matches',
  invalid,
  disabled,
  autoFocus,
  className,
}: {
  id?: string
  value: string | null
  /** Shown on the trigger; defaults to the matching option's label. */
  selectedLabel?: ReactNode
  groups: EntityGroup[]
  onChange: (value: string) => void
  placeholder?: string
  create?: { label: (query: string) => string; onSelect: (query: string) => void }
  /** Live options from a search service, listed after the local groups (e.g. address search). */
  remote?: RemoteOptions
  emptyText?: string
  invalid?: boolean
  disabled?: boolean
  autoFocus?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlighted, setHighlighted] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  // Enter picks an option and focus returns to the trigger; Chrome then delivers the same key's keypress to the trigger
  // as a click, which would reopen the list. Ignore reopen requests for a moment after a pick.
  const closedAt = useRef(0)
  const selected = groups.flatMap((g) => g.options).find((o) => o.value === value)
  const shown = selectedLabel ?? selected?.label

  const close = () => {
    closedAt.current = Date.now()
    setOpen(false)
    setQuery('')
    setHighlighted('')
  }

  return (
    <Popover open={open} onOpenChange={(o) => (o ? Date.now() - closedAt.current > 250 && setOpen(true) : close())}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          autoFocus={autoFocus}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          onKeyDown={(e) => {
            // Start typing on the field: open it with what was typed. Fast typists get ahead of the focus move, so
            // keys that still land on the trigger are appended to the query.
            if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && (open || e.key !== ' ')) {
              e.preventDefault()
              const key = e.key
              setQuery((q) => (open ? q + key : key))
              setOpen(true)
              requestAnimationFrame(() => inputRef.current?.focus())
            }
          }}
          className={cn(inputCls, 'flex items-center gap-2 text-left disabled:cursor-not-allowed disabled:opacity-50', invalid ? 'border-error' : 'border-line', className)}
        >
          <span className={cn('min-w-0 flex-1 truncate', !shown && 'text-fg-3')}>{shown ?? placeholder}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-fg-3" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          inputRef.current?.focus()
        }}
        style={{ width: 'max(var(--radix-popover-trigger-width), 18rem)', maxWidth: 'min(28rem, calc(100vw - 20px))' }}>
        <Command label={placeholder} filter={wordFilter} value={highlighted} onValueChange={setHighlighted} className="flex flex-col">
          <Command.Input ref={inputRef} value={query} onValueChange={setQuery} placeholder={placeholder} className="h-10 border-b border-line bg-transparent px-3 text-[13.5px] outline-none placeholder:text-fg-3" />
          <Command.List>
            {/* Only the options scroll; the "New…" row below stays put, so it never sits on top of an option. */}
            <div className="max-h-72 overflow-y-auto p-1.5">
              {!remote && <Command.Empty className="px-3 py-4 text-center text-[13px] text-fg-3">{emptyText}</Command.Empty>}
              {groups
                .filter((g) => g.options.length)
                .map((g) => (
                  <Command.Group
                    key={g.heading}
                    heading={g.heading}
                    className={GROUP_CLS}
                  >
                    {g.options.map((o) => (
                      <Command.Item
                        key={o.value}
                        value={`${g.heading}:${o.value}`}
                        keywords={[o.label, ...(o.sub ? [o.sub] : []), ...(o.keywords ?? [])]}
                        onSelect={() => {
                          onChange(o.value)
                          close()
                        }}
                        className={ITEM_CLS}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{o.label}</span>
                          {o.sub && <span className="block truncate text-[11.5px] text-fg-3">{o.sub}</span>}
                        </span>
                        {o.value === value && <Check className="size-3.5 shrink-0" aria-hidden />}
                      </Command.Item>
                    ))}
                  </Command.Group>
                ))}
              {open && remote && <RemoteGroup remote={remote} query={query} onPicked={close} onQuery={setQuery} highlighted={highlighted} onHighlight={setHighlighted} />}
            </div>
            {/* The provider's attribution stays in view under the results (Google requires it next to its suggestions). */}
            {remote?.footer && query.trim().length >= 3 && <div className="flex justify-end border-t border-line-subtle px-3.5 pt-2.5 pb-1.5">{remote.footer}</div>}
            {create && (
              <Command.Item
                value="__create__"
                forceMount
                onSelect={() => {
                  const q = query
                  close()
                  create.onSelect(q)
                }}
                className="flex cursor-pointer items-center gap-2 border-t border-line-subtle px-3.5 py-2.5 text-[13px] font-medium text-accent data-[selected=true]:bg-accent-subtle"
              >
                <Plus className="size-3.5" aria-hidden /> {create.label(query.trim())}
              </Command.Item>
            )}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
