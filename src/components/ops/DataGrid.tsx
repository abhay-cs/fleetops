// Spreadsheet-like grid: TanStack Table (sorting, global filter, row selection) + TanStack Virtual (rows).
// Keyboard: arrows/Home/End/PgUp/PgDn move the active cell, Enter or F2 edits, Esc cancels, Space selects,
// Shift+Enter opens the row. Every committed edit goes through onEdit (which logs a correction server-side).
// Optional detail rows (renderDetail): a ▸ toggle per row opens a panel under it; → on the first column opens it, ← closes.
// Optional groups (groupBy): rows sit under a header row per group (like the sections of an Excel sheet); a click folds one.
import {
  createFilteredRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowSelectionFeature,
  rowSortingFeature,
  columnFilteringFeature,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Download, Pencil } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { DropdownMenu } from '@/registry/components/dropdown-menu/dropdown-menu'
import { downloadCsv, downloadXlsx, type ExportCell } from '~/lib/export'
import { cn } from '~/lib/utils'
import { Bone } from './Loading'

export type EditKind = 'text' | 'number' | 'date' | 'money' | 'select'

export interface GridColumn<T> {
  id: string
  /** Header text; mirrors the Excel column name where one exists. */
  header: string
  width: number
  align?: 'left' | 'right' | 'center'
  /** Plain value used for sorting, searching and (by default) export. */
  value: (row: T) => string | number | null
  cell?: (row: T) => ReactNode
  edit?: {
    field: string
    kind: EditKind
    options?: string[]
    /** Value placed in the editor (defaults to value()). */
    initial?: (row: T) => string
    disabled?: (row: T) => boolean
  }
  exportValue?: (row: T) => ExportCell
  /** Stays visible while scrolling horizontally. */
  pinned?: boolean
  sortable?: boolean
  hideInExport?: boolean
  /** Excel number format for this column's numbers, e.g. '#,##0.00'. */
  exportFormat?: string
  /** Footer total over the rows on screen (after search), also written as the export's last row. */
  total?: (rows: T[]) => { value: ExportCell; display?: ReactNode }
}

export interface DataGridProps<T extends RowData> {
  rows: T[]
  columns: GridColumn<T>[]
  getRowId: (row: T) => string
  ariaLabel: string
  exportName: string
  search?: string
  loading?: boolean
  onEdit?: (row: T, field: string, value: string, previous: string) => void
  onOpen?: (row: T) => void
  /** Read-only grids: a single click opens the row (default is double-click, which edit grids use for cells). */
  openOnClick?: boolean
  selectable?: boolean
  selection?: Record<string, boolean>
  onSelectionChange?: (next: Record<string, boolean>) => void
  rowClassName?: (row: T) => string | undefined
  empty?: ReactNode
  /** Scroll to and highlight this row once data is loaded. */
  focusRowId?: string
  footerExtra?: ReactNode
  /** Label in the first cell of the totals row (shown when any column defines `total`). */
  totalsLabel?: string
  /** A panel shown under a row when it is opened with its ▸ toggle. */
  renderDetail?: (row: T) => ReactNode
  /** Open detail rows by id (controlled); left out, the grid keeps its own. */
  expanded?: Record<string, boolean>
  onExpandedChange?: (next: Record<string, boolean>) => void
  /** Puts rows under a header row per group; sorting applies inside each group. */
  groupBy?: (row: T) => string
  /** Group order (others follow by name). */
  groupOrder?: string[]
}

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric },
  columnFilteringFeature,
  globalFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  filterFns: { includesString: filterFn_includesString },
  rowSelectionFeature,
})

const ROW_H = 34
const GROUP_H = 34
const SELECT_W = 36
const EXPAND_W = 28
/** First guess for an open detail panel's height; the real height is measured once it renders. */
const DETAIL_GUESS = 260

export function DataGrid<T extends RowData>(props: DataGridProps<T>) {
  const { rows, columns, getRowId, ariaLabel, exportName, search = '', loading, onEdit, onOpen, openOnClick, selectable, rowClassName, empty, focusRowId, footerExtra, totalsLabel = 'Total', renderDetail, groupBy, groupOrder } = props

  const [internalExp, setInternalExp] = useState<Record<string, boolean>>({})
  const expandedMap = props.expanded ?? internalExp
  const setExpanded = props.onExpandedChange ?? setInternalExp
  const isOpen = (id: string) => !!renderDetail && !!expandedMap[id]
  const toggleOpen = (id: string, open = !expandedMap[id]) => setExpanded({ ...expandedMap, [id]: open })
  const lead = (selectable ? SELECT_W : 0) + (renderDetail ? EXPAND_W : 0)

  const [internalSel, setInternalSel] = useState<Record<string, boolean>>({})
  const rowSelection = props.selection ?? internalSel
  const setRowSelection = props.onSelectionChange ?? setInternalSel

  const defs = useMemo<ColumnDef<typeof features, T>[]>(
    () =>
      columns.map((c) => ({
        id: c.id,
        header: c.header,
        accessorFn: (row: T) => c.value(row) ?? '',
        enableSorting: c.sortable !== false,
        sortFn: 'alphanumeric',
        enableGlobalFilter: true,
        size: c.width,
      })) as ColumnDef<typeof features, T>[],
    [columns],
  )

  const table = useTable({
    features,
    columns: defs,
    data: rows,
    getRowId: (r: T) => getRowId(r),
    state: { globalFilter: search, rowSelection },
    onRowSelectionChange: (u: unknown) => setRowSelection(typeof u === 'function' ? (u as (p: Record<string, boolean>) => Record<string, boolean>)(rowSelection) : (u as Record<string, boolean>)),
    globalFilterFn: 'includesString',
    enableRowSelection: !!selectable,
  } as never) as ReturnType<typeof useTable<typeof features, T>>

  const model = table.getRowModel().rows
  const visibleCols = columns

  // Groups: the sorted rows reordered group by group; rows of a folded group leave `visible` (keyboard and rendering).
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const { visible, items, itemOfVisible } = useMemo(() => {
    // `zebra`: every other row, counted from the top of its group so a group always starts on a plain row.
    type Item = { kind: 'group'; key: string; count: number; open: boolean } | { kind: 'row'; vis: number; zebra: boolean }
    if (!groupBy) return { visible: model, items: model.map((_, i): Item => ({ kind: 'row', vis: i, zebra: i % 2 === 1 })), itemOfVisible: model.map((_, i) => i) }
    const byGroup = new Map<string, typeof model>()
    for (const r of model) {
      const g = groupBy(r.original)
      byGroup.set(g, [...(byGroup.get(g) ?? []), r])
    }
    const rank = (g: string) => {
      const i = groupOrder?.indexOf(g) ?? -1
      return i < 0 ? Number.MAX_SAFE_INTEGER : i
    }
    const keys = [...byGroup.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    const vis: typeof model = []
    const its: Item[] = []
    const ofVis: number[] = []
    for (const key of keys) {
      const rs = byGroup.get(key)!
      const open = !folded.has(key)
      its.push({ kind: 'group', key, count: rs.length, open })
      if (!open) continue
      for (const [i, r] of rs.entries()) {
        ofVis.push(its.length)
        its.push({ kind: 'row', vis: vis.length, zebra: i % 2 === 1 })
        vis.push(r)
      }
    }
    return { visible: vis, items: its, itemOfVisible: ofVis }
  }, [model, groupBy, groupOrder, folded])

  // pinned (sticky) columns: cumulative left offsets
  const offsets = useMemo(() => {
    let left = lead
    const map = new Map<string, number>()
    for (const c of visibleCols) {
      if (!c.pinned) continue
      map.set(c.id, left)
      left += c.width
    }
    return map
  }, [visibleCols, lead])
  const totalWidth = lead + visibleCols.reduce((s, c) => s + c.width, 0)

  const scrollRef = useRef<HTMLDivElement>(null)
  // Detail panels span the visible width (not the grid's full scroll width), so they need the viewport's width.
  const [viewW, setViewW] = useState(1200)
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !renderDetail || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setViewW(el.clientWidth))
    ro.observe(el)
    setViewW(el.clientWidth)
    return () => ro.disconnect()
  }, [renderDetail])
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const it = items[i]
      if (!it || it.kind === 'group') return GROUP_H
      return isOpen(visible[it.vis]!.id) ? ROW_H + DETAIL_GUESS : ROW_H
    },
    // first paint (and non-layout environments like tests) before the container is measured
    initialRect: { width: 1200, height: 600 },
    overscan: 12,
    getItemKey: (i) => {
      const it = items[i]
      return !it ? i : it.kind === 'group' ? `group:${it.key}` : visible[it.vis]!.id
    },
  })

  const [active, setActive] = useState<{ row: number; col: number } | null>(null)
  const [editing, setEditing] = useState<{ rowId: string; colId: string } | null>(null)
  const [flash, setFlash] = useState<string | null>(null)

  const clampActive = useCallback(
    (r: number, c: number) => ({ row: Math.max(0, Math.min(visible.length - 1, r)), col: Math.max(0, Math.min(visibleCols.length - 1, c)) }),
    [visible.length, visibleCols.length],
  )

  const scrollCellIntoView = useCallback(
    (r: number, c: number) => {
      virtualizer.scrollToIndex(itemOfVisible[r] ?? r, { align: 'auto' })
      requestAnimationFrame(() => {
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`)
        el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    },
    [virtualizer, itemOfVisible],
  )

  useEffect(() => {
    if (!focusRowId || !visible.length) return
    const idx = visible.findIndex((r) => r.id === focusRowId)
    if (idx < 0) return
    setActive({ row: idx, col: 0 })
    setFlash(focusRowId)
    virtualizer.scrollToIndex(itemOfVisible[idx] ?? idx, { align: 'center' })
    const t = setTimeout(() => setFlash(null), 1000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRowId, visible.length])

  const startEdit = (r: number, c: number) => {
    const col = visibleCols[c]
    const row = visible[r]
    if (!col?.edit || !row || !onEdit || col.edit.disabled?.(row.original)) return false
    setEditing({ rowId: row.id, colId: col.id })
    return true
  }

  const commit = (row: T, col: GridColumn<T>, value: string) => {
    setEditing(null)
    const prev = col.edit?.initial ? col.edit.initial(row) : String(col.value(row) ?? '')
    if (value.trim() !== prev.trim() && col.edit) onEdit?.(row, col.edit.field, value, prev)
    scrollRef.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing || !visible.length) return
    const a = active ?? { row: 0, col: 0 }
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 400) / ROW_H) - 2)
    let next: { row: number; col: number } | null = null
    switch (e.key) {
      case 'ArrowDown': next = clampActive(a.row + 1, a.col); break
      case 'ArrowUp': next = clampActive(a.row - 1, a.col); break
      case 'ArrowRight':
        // Tree-grid convention: → on the first column opens the row's detail, ← closes it.
        if (renderDetail && a.col === 0 && visible[a.row] && !isOpen(visible[a.row]!.id)) {
          toggleOpen(visible[a.row]!.id, true)
          e.preventDefault()
          return
        }
        next = clampActive(a.row, a.col + 1)
        break
      case 'ArrowLeft':
        if (renderDetail && a.col === 0 && visible[a.row] && isOpen(visible[a.row]!.id)) {
          toggleOpen(visible[a.row]!.id, false)
          e.preventDefault()
          return
        }
        next = clampActive(a.row, a.col - 1)
        break
      case 'PageDown': next = clampActive(a.row + page, a.col); break
      case 'PageUp': next = clampActive(a.row - page, a.col); break
      case 'Home': next = e.ctrlKey || e.metaKey ? clampActive(0, 0) : clampActive(a.row, 0); break
      case 'End': next = e.ctrlKey || e.metaKey ? clampActive(visible.length - 1, visibleCols.length - 1) : clampActive(a.row, visibleCols.length - 1); break
      case 'Enter':
        if (e.shiftKey && onOpen && visible[a.row]) onOpen(visible[a.row]!.original)
        else if (!startEdit(a.row, a.col)) {
          if (onOpen && visible[a.row]) onOpen(visible[a.row]!.original)
          // Grids without a row action open through a link in the cell (e.g. the unit number), so Enter follows it.
          else scrollRef.current?.querySelector<HTMLAnchorElement>(`[data-cell="${a.row}:${a.col}"] a[href]`)?.click()
        }
        e.preventDefault()
        return
      case 'F2':
        startEdit(a.row, a.col)
        e.preventDefault()
        return
      case ' ':
        if (selectable && visible[a.row]) visible[a.row]!.toggleSelected()
        e.preventDefault()
        return
      default:
        return
    }
    e.preventDefault()
    setActive(next)
    scrollCellIntoView(next.row, next.col)
  }

  const exportable = visibleCols.filter((c) => !c.hideInExport)
  const exportColumns = exportable.map((c) => ({ header: c.header, width: c.width, format: c.exportFormat, value: (r: T) => (c.exportValue ? c.exportValue(r) : c.value(r)) }))
  const exportRows = () => model.map((r) => r.original)
  const hasTotals = visibleCols.some((c) => c.total)
  const totals = hasTotals && model.length ? visibleCols.map((c) => (c.total ? c.total(model.map((r) => r.original)) : null)) : null
  const exportTotals = () =>
    totals ? exportable.map((c, i) => (i === 0 && !c.total ? totalsLabel : (totals[visibleCols.indexOf(c)]?.value ?? null))) : undefined
  const selectedCount = Object.values(rowSelection).filter(Boolean).length

  const sortedId = visibleCols.find((c) => table.getColumn(c.id)?.getIsSorted())?.id
  const headerCell = (c: GridColumn<T>, i: number) => {
    const col = table.getColumn(c.id)
    const sorted = col?.getIsSorted() ?? false
    const canSort = c.sortable !== false
    const Icon = sorted === 'asc' ? ArrowUp : ArrowDown
    return (
      <div
        key={c.id}
        role="columnheader"
        aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}
        aria-colindex={i + 1}
        className={cn(
          'flex h-full shrink-0 items-center px-3 text-[12.5px] font-medium text-fg-3',
          c.pinned && 'sticky z-20 bg-surface shadow-[inset_-1px_0_0_var(--border)]',
          sorted && 'bg-(--grid-sorted) text-fg',
          c.align === 'right' && 'justify-end',
          c.align === 'center' && 'justify-center',
        )}
        style={{ width: c.width, left: offsets.get(c.id) }}
      >
        {canSort ? (
          <button
            type="button"
            tabIndex={-1}
            className={cn('group inline-flex min-w-0 items-center gap-1.5 hover:text-fg', c.align === 'right' && 'flex-row-reverse')}
            onClick={col?.getToggleSortingHandler()}
          >
            <span className="truncate">{c.header}</span>
            {sorted && <Icon className="size-3.5 shrink-0 opacity-85" aria-hidden />}
          </button>
        ) : (
          <span className="truncate">{c.header}</span>
        )}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel border border-line bg-surface">
      <div
        ref={scrollRef}
        role="grid"
        aria-label={ariaLabel}
        aria-rowcount={visible.length + 1}
        aria-colcount={visibleCols.length}
        aria-multiselectable={selectable || undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={() => !active && visible.length && setActive({ row: 0, col: 0 })}
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:outline-offset-[-2px]"
      >
        <div style={{ width: totalWidth, minWidth: '100%' }}>
          {/* header */}
          <div role="row" aria-rowindex={1} className="sticky top-0 z-30 flex h-[38px] border-b border-line bg-surface" style={{ width: totalWidth, minWidth: '100%' }}>
            {selectable && (
              <div className="sticky left-0 z-20 flex h-full shrink-0 items-center justify-center bg-surface" style={{ width: SELECT_W }}>
                <input
                  type="checkbox"
                  aria-label="Select all rows"
                  className="size-3.5 accent-(--accent)"
                  checked={table.getIsAllRowsSelected()}
                  ref={(el) => {
                    if (el) el.indeterminate = !table.getIsAllRowsSelected() && selectedCount > 0
                  }}
                  onChange={table.getToggleAllRowsSelectedHandler()}
                  tabIndex={-1}
                />
              </div>
            )}
            {renderDetail && <div className="sticky z-20 h-full shrink-0 bg-surface" style={{ width: EXPAND_W, left: selectable ? SELECT_W : 0 }} aria-hidden />}
            {visibleCols.map(headerCell)}
          </div>

          {/* body */}
          {loading && !rows.length ? (
            <SkeletonRows columns={visibleCols} lead={lead} />
          ) : !model.length ? (
            <div className="sticky left-0 flex w-full max-w-[100vw] justify-center p-10">{empty ?? <p className="text-fg-3">No rows match.</p>}</div>
          ) : (
            <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((vi) => {
                const item = items[vi.index]!
                if (item.kind === 'group')
                  return (
                    <div key={`group:${item.key}`} ref={virtualizer.measureElement} data-index={vi.index} className="absolute left-0" style={{ transform: `translateY(${vi.start}px)`, width: totalWidth, minWidth: '100%' }}>
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-expanded={item.open}
                        className="sticky left-0 flex items-center gap-2 border-b border-line bg-(--grid-group) px-3 text-left text-[12.5px] font-semibold text-fg-2 hover:text-fg"
                        style={{ height: GROUP_H, width: '100%', minWidth: totalWidth }}
                        onClick={() =>
                          setFolded((f) => {
                            const n = new Set(f)
                            if (n.has(item.key)) n.delete(item.key)
                            else n.add(item.key)
                            return n
                          })
                        }
                      >
                        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', !item.open && '-rotate-90')} aria-hidden />
                        {item.key}
                        <span className="font-normal text-fg-3 tabular">{item.count}</span>
                      </button>
                    </div>
                  )
                const vIdx = item.vis
                const row = visible[vIdx]!
                const selected = row.getIsSelected()
                const isActiveRow = active?.row === vIdx
                const open = isOpen(row.id)
                return (
                  <div key={row.id} ref={virtualizer.measureElement} data-index={vi.index} className="absolute left-0" style={{ transform: `translateY(${vi.start}px)`, width: totalWidth, minWidth: '100%' }}>
                  <div
                    role="row"
                    aria-rowindex={vIdx + 2}
                    aria-selected={selectable ? selected : undefined}
                    data-row-id={row.id}
                    aria-expanded={renderDetail ? open : undefined}
                    className={cn(
                      'group/row relative flex border-b border-line-subtle',
                      selected ? 'bg-(--grid-row-selected)' : cn(item.zebra ? 'bg-(--grid-zebra)' : 'bg-surface', 'hover:bg-(--grid-row-hover)'),
                      flash === row.id && 'animate-[fleet-row-flash_900ms_var(--ease-standard)]',
                      openOnClick && onOpen && 'cursor-pointer',
                      rowClassName?.(row.original),
                    )}
                    style={{ height: ROW_H, width: totalWidth, minWidth: '100%' }}
                    onDoubleClick={() => !editing && !openOnClick && onOpen?.(row.original)}
                    onClick={() => openOnClick && !editing && onOpen?.(row.original)}
                  >
                    {selectable && (
                      <div className={cn('sticky left-0 z-10 flex shrink-0 items-center justify-center', selected ? 'bg-(--grid-row-selected)' : 'bg-inherit')} style={{ width: SELECT_W, background: 'inherit' }}>
                        <input
                          type="checkbox"
                          aria-label={`Select row ${vIdx + 1}`}
                          className="size-3.5 accent-(--accent)"
                          checked={selected}
                          onChange={row.getToggleSelectedHandler()}
                          tabIndex={-1}
                        />
                      </div>
                    )}
                    {renderDetail && (
                      <div className="sticky z-10 flex shrink-0 items-center justify-center" style={{ width: EXPAND_W, left: selectable ? SELECT_W : 0, background: 'inherit' }}>
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-expanded={open}
                          aria-label={open ? `Close details for row ${vIdx + 1}` : `Show details for row ${vIdx + 1}`}
                          className="grid size-6 place-items-center rounded text-fg-3 hover:bg-muted hover:text-fg"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleOpen(row.id)
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90 text-accent')} />
                        </button>
                      </div>
                    )}
                    {visibleCols.map((c, ci) => {
                      const isActive = isActiveRow && active?.col === ci
                      const isEditing = editing?.rowId === row.id && editing.colId === c.id
                      const editable = !!c.edit && !!onEdit && !c.edit.disabled?.(row.original)
                      return (
                        <div
                          key={c.id}
                          role="gridcell"
                          aria-colindex={ci + 1}
                          aria-readonly={!editable || undefined}
                          data-cell={`${vIdx}:${ci}`}
                          className={cn(
                            'group/cell relative flex h-full shrink-0 items-center gap-1.5 overflow-hidden px-3 text-[13.5px] whitespace-nowrap',
                            c.pinned && 'sticky z-10 shadow-[inset_-1px_0_0_var(--border)]',
                            c.id === sortedId && !c.pinned && 'bg-(--grid-sorted)/70 group-hover/row:bg-transparent',
                            c.align === 'right' && 'justify-end text-right',
                            c.align === 'center' && 'justify-center',
                            isActive && 'z-20 outline-2 -outline-offset-2 outline-accent',
                            editable && !isEditing && 'cursor-text hover:shadow-[inset_0_0_0_1px_var(--border-strong)]',
                          )}
                          style={{ width: c.width, left: offsets.get(c.id), background: c.pinned ? 'inherit' : undefined }}
                          onClick={() => setActive({ row: vIdx, col: ci })}
                          onDoubleClick={(e) => {
                            if (startEdit(vIdx, ci)) e.stopPropagation()
                          }}
                        >
                          {isEditing ? (
                            <CellEditor
                              kind={c.edit!.kind}
                              options={c.edit!.options}
                              initial={c.edit!.initial ? c.edit!.initial(row.original) : String(c.value(row.original) ?? '')}
                              align={c.align}
                              onCommit={(v) => commit(row.original, c, v)}
                              onCancel={() => {
                                setEditing(null)
                                scrollRef.current?.focus({ preventScroll: true })
                              }}
                            />
                          ) : c.cell ? (
                            c.cell(row.original)
                          ) : (
                            <span className="truncate">{String(c.value(row.original) ?? '') || <span className="text-fg-3">—</span>}</span>
                          )}
                          {editable && !isEditing && (
                            <Pencil
                              aria-hidden
                              className={cn('pointer-events-none absolute size-3 text-fg-3 opacity-0 group-hover/cell:opacity-60', c.align === 'right' ? 'left-1.5' : 'right-1.5')}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                  {open && (
                    <div className="sticky left-0 border-b border-line-subtle bg-muted/60" style={{ width: viewW }}>
                      {renderDetail!(row.original)}
                    </div>
                  )}
                  </div>
                )
              })}
            </div>
          )}

          {/* totals: sticks to the bottom of the scroll area so it stays visible like a frozen Excel row */}
          {totals && (
            <div role="row" aria-label={totalsLabel} className="sticky bottom-0 z-30 flex h-[38px] border-t border-line-strong bg-muted font-semibold" style={{ width: totalWidth, minWidth: '100%' }}>
              {lead > 0 && <div className="sticky left-0 z-20 shrink-0 bg-muted" style={{ width: lead }} />}
              {visibleCols.map((c, ci) => {
                const t = totals[ci]
                return (
                  <div
                    key={c.id}
                    role="gridcell"
                    className={cn('flex h-full shrink-0 items-center overflow-hidden px-3 text-[13.5px] tabular', c.pinned && 'sticky z-10 bg-muted shadow-[inset_-1px_0_0_var(--border)]', c.align === 'right' && 'justify-end text-right', c.align === 'center' && 'justify-center')}
                    style={{ width: c.width, left: offsets.get(c.id) }}
                  >
                    {t ? (t.display ?? (typeof t.value === 'number' ? t.value.toLocaleString('en-CA') : String(t.value ?? ''))) : ci === 0 ? <span className="text-[12.5px] font-medium text-fg-2">{totalsLabel}</span> : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* footer */}
      <div className="flex h-9 shrink-0 items-center gap-3 border-t border-line bg-muted px-3 text-xs text-fg-2">
        <span className="tabular">
          {model.length.toLocaleString()} {model.length === 1 ? 'row' : 'rows'}
          {model.length !== rows.length && <span className="text-fg-3"> of {rows.length.toLocaleString()}</span>}
          {selectedCount > 0 && <span className="text-accent"> · {selectedCount} selected</span>}
        </span>
        <span className="hidden text-fg-3 lg:inline">{['↑↓←→ move', onEdit && 'double-click or Enter to edit', onOpen && (openOnClick ? 'Click or Shift+Enter open' : 'Shift+Enter open'), selectable && 'Space select'].filter(Boolean).join(' · ')}</span>
        <span className="ml-auto flex items-center gap-2">
          {footerExtra}
          <DropdownMenu
            label="Export"
            icon={<Download className="size-3.5" />}
            items={[
              { label: 'Excel (.xlsx)', onSelect: () => void downloadXlsx(exportName, exportName, exportColumns, exportRows(), { totals: exportTotals() }) },
              { label: 'CSV', onSelect: () => downloadCsv(exportName, exportColumns, exportRows(), exportTotals()) },
            ]}
          />
        </span>
      </div>
    </div>
  )
}

function CellEditor({ kind, options, initial, align, onCommit, onCancel }: { kind: EditKind; options?: string[]; initial: string; align?: string; onCommit: (v: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (v: string | null) => {
    if (done.current) return
    done.current = true
    if (v == null) onCancel()
    else onCommit(v)
  }
  const common = {
    autoFocus: true,
    className: cn('absolute inset-0 h-full w-full bg-raised px-2 text-[13px] text-fg shadow-[inset_0_0_0_2px_var(--accent)] outline-none', align === 'right' && 'text-right', (kind === 'money' || kind === 'number') && 'num'),
    onBlur: () => finish(value),
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
      e.stopPropagation()
      if (e.key === 'Enter') finish(value)
      else if (e.key === 'Escape') finish(null)
    },
  }
  if (kind === 'select')
    return (
      <select {...common} value={value} onChange={(e) => { setValue(e.target.value); done.current = true; onCommit(e.target.value) }}>
        {!options?.includes(value) && <option value={value}>{value || '—'}</option>}
        {options?.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    )
  return (
    <input
      {...common}
      type={kind === 'date' ? 'date' : 'text'}
      inputMode={kind === 'money' ? 'decimal' : kind === 'number' ? 'numeric' : undefined}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select?.()}
    />
  )
}

function SkeletonRows<T>({ columns, lead }: { columns: GridColumn<T>[]; lead: number }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading rows" className="fleet-loading">
      {Array.from({ length: 14 }, (_, i) => (
        <div key={i} className="flex border-b border-line-subtle" style={{ height: ROW_H }}>
          {lead > 0 && <div style={{ width: lead }} className="shrink-0" />}
          {columns.map((c) => (
            <div key={c.id} className="flex shrink-0 items-center px-3" style={{ width: c.width }}>
              <Bone i={i} className="h-2.5" style={{ width: `${40 + ((i * 7 + c.width) % 50)}%` }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
