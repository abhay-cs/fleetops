import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Money as MoneyBlock } from '@shared/types'
import { DataGrid, type GridColumn } from '~/components/ops/DataGrid'
import { Money } from '~/components/ops/Money'
import { StatusPill } from '~/components/ops/StatusPill'
import { toCsv } from '~/lib/export'

afterEach(cleanup)

const usd: MoneyBlock = {
  amountOriginalMinor: 10_000,
  currencyOriginal: 'USD',
  currencySource: 'explicit',
  amountCadMinor: 13_712,
  fxRateMicro: 1_371_200,
  fxRateDate: '2026-09-25',
  fxProvisional: false,
}
const assumedCad: MoneyBlock = { ...usd, currencyOriginal: 'CAD', currencySource: 'assumed', amountOriginalMinor: 5_000, amountCadMinor: 5_000, fxRateMicro: 1_000_000 }

describe('StatusPill', () => {
  it('always pairs colour with a word', () => {
    render(<StatusPill status="needs_review" />)
    expect(screen.getByText('Needs review')).toBeTruthy()
  })
  it('keeps the label for screen readers when compact', () => {
    render(<StatusPill status="approved" compact />)
    expect(screen.getByText('Approved').className).toContain('sr-only')
  })
})

describe('Money', () => {
  it('shows the frozen CAD amount with a USD marker', () => {
    render(<Money money={usd} mode="cad" />)
    expect(screen.getByText(/137\.12/)).toBeTruthy()
    expect(screen.getByText('USD')).toBeTruthy()
  })
  it('shows the original amount when the global toggle says so', () => {
    render(<Money money={usd} mode="orig" />)
    expect(screen.getByText(/100\.00 USD/)).toBeTruthy()
  })
  it('marks assumed-CAD amounts', () => {
    const { container } = render(<Money money={assumedCad} mode="cad" />)
    expect(container.querySelector('.decoration-dotted')).toBeTruthy()
  })
  it('renders a dash for no amount', () => {
    render(<Money money={{ ...usd, amountOriginalMinor: null, amountCadMinor: null }} mode="cad" />)
    expect(screen.getByText('—')).toBeTruthy()
  })
})

describe('CSV export', () => {
  it('escapes quotes, commas and newlines', () => {
    const csv = toCsv([{ header: 'By', value: (r: { by: string }) => r.by }], [{ by: 'Keystone- $512.40, "rush"' }, { by: 'two\nlines' }])
    expect(csv).toBe('By\r\n"Keystone- $512.40, ""rush"""\r\n"two\nlines"')
  })
})

describe('DataGrid', () => {
  // happy-dom has no layout engine; give elements a size so the row virtualizer renders rows.
  const rect = HTMLElement.prototype.getBoundingClientRect
  beforeAll(() => {
    HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 600, width: 1200, height: 600, toJSON: () => ({}) })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 600 })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1200 })
  })
  afterAll(() => {
    HTMLElement.prototype.getBoundingClientRect = rect
  })
  type Row = { id: string; repairs: string }
  const rows: Row[] = [
    { id: 'a', repairs: 'Brake adjustment' },
    { id: 'b', repairs: 'Replace mud flaps' },
  ]
  const columns: GridColumn<Row>[] = [{ id: 'repairs', header: 'Repairs done', width: 200, value: (r) => r.repairs, edit: { field: 'repairsText', kind: 'text' } }]

  it('edits a cell with Enter and reports field, new value and previous value', () => {
    const onEdit = vi.fn()
    render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={columns} getRowId={(r) => r.id} onEdit={onEdit} />)
    const cell = screen.getByText('Replace mud flaps')
    fireEvent.doubleClick(cell.closest('[role=gridcell]')!)
    const input = screen.getByDisplayValue('Replace mud flaps')
    fireEvent.change(input, { target: { value: 'Replace mud flaps x2' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onEdit).toHaveBeenCalledWith(rows[1], 'repairsText', 'Replace mud flaps x2', 'Replace mud flaps')
  })

  it('Escape cancels without saving', () => {
    const onEdit = vi.fn()
    render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={columns} getRowId={(r) => r.id} onEdit={onEdit} />)
    fireEvent.doubleClick(screen.getByText('Brake adjustment').closest('[role=gridcell]')!)
    const input = screen.getByDisplayValue('Brake adjustment')
    fireEvent.change(input, { target: { value: 'oops' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onEdit).not.toHaveBeenCalled()
    expect(screen.getByText('Brake adjustment')).toBeTruthy()
  })

  it('filters rows with the search box value', () => {
    render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={columns} getRowId={(r) => r.id} search="brake" />)
    expect(screen.getByText('Brake adjustment')).toBeTruthy()
    expect(screen.queryByText('Replace mud flaps')).toBeNull()
  })

  it('moves the active cell with the keyboard', async () => {
    render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={columns} getRowId={(r) => r.id} />)
    const grid = screen.getByRole('grid')
    await act(async () => {
      grid.focus()
      fireEvent.keyDown(grid, { key: 'ArrowDown' })
    })
    expect(screen.getByText('Replace mud flaps').closest('[role=gridcell]')!.className).toContain('outline-accent')
  })

  describe('without a row action (Units grid)', () => {
    const followed = vi.fn()
    const linked: GridColumn<Row>[] = [
      { id: 'unit', header: 'Unit', width: 100, value: (r) => r.id, cell: (r) => <a href={`/units/${r.id}`} onClick={(e) => { e.preventDefault(); followed(r.id) }}>{r.id}</a> },
      { id: 'repairs', header: 'Repairs done', width: 200, value: (r) => r.repairs },
    ]
    afterEach(() => followed.mockClear())

    it('Enter on a cell with a link follows the link', async () => {
      render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={linked} getRowId={(r) => r.id} />)
      const grid = screen.getByRole('grid')
      await act(async () => {
        grid.focus()
        fireEvent.keyDown(grid, { key: 'ArrowDown' })
      })
      await act(async () => {
        fireEvent.keyDown(grid, { key: 'Enter' })
      })
      expect(followed).toHaveBeenCalledWith('b')
    })

    it('Enter or double-click on a plain cell does nothing', async () => {
      render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={linked} getRowId={(r) => r.id} />)
      const grid = screen.getByRole('grid')
      fireEvent.doubleClick(screen.getByText('Brake adjustment').closest('[role=gridcell]')!)
      await act(async () => {
        grid.focus()
        fireEvent.keyDown(grid, { key: 'ArrowRight' })
      })
      await act(async () => {
        fireEvent.keyDown(grid, { key: 'Enter' })
      })
      expect(followed).not.toHaveBeenCalled()
    })

    it('only advertises the shortcuts the grid supports', () => {
      render(<DataGrid ariaLabel="grid" exportName="x" rows={rows} columns={linked} getRowId={(r) => r.id} />)
      expect(screen.getByText('↑↓←→ move')).toBeTruthy()
      expect(screen.queryByText(/Shift\+Enter open/)).toBeNull()
    })
  })
})
