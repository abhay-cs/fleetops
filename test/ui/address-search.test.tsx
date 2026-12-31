import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityPicker, type EntityOption, type RemoteOptions } from '~/components/ops/EntityPicker'

afterEach(cleanup)

const costco = { value: 'b1', label: 'Costco Wholesale', sub: 'Winnipeg, MB', refine: true }
const street = { value: 'a1', label: '1000 Regent Ave W', sub: 'Winnipeg, MB' }

function setup(search: () => Promise<string>, wider: (q: string) => Promise<EntityOption[]> = async () => []) {
  const onPick = vi.fn()
  const remote: RemoteOptions = {
    heading: 'Addresses',
    useOptions: (q) => ({ options: q.startsWith('1000') ? [street] : q === 'costco' ? [costco] : [], loading: false, error: null }),
    onPick,
    refine: { heading: 'Businesses', busy: 'Finding its street address…', search },
    more: { label: (q) => `Search Google for ${q}`, heading: 'Google results', busy: 'Searching Google…', empty: 'Nothing.', search: wider },
  }
  render(<EntityPicker value={null} groups={[]} onChange={() => {}} remote={remote} placeholder="Place" />)
  fireEvent.click(screen.getByRole('button'))
  const input = screen.getByPlaceholderText('Place')
  fireEvent.change(input, { target: { value: 'costco' } })
  return { onPick, input: input as HTMLInputElement }
}

describe('address search: businesses', () => {
  it('picking a business searches for its street address, and only that address is chosen', async () => {
    const { onPick, input } = setup(async () => '1000 Regent Ave W, Winnipeg, MB')
    fireEvent.click(screen.getByText('Costco Wholesale'))
    const address = await screen.findByText('1000 Regent Ave W')
    expect(input.value).toBe('1000 Regent Ave W, Winnipeg, MB')
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.click(address)
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick).toHaveBeenCalledWith(street)
  })

  it('searches wider when asked, then the picked result leads to its address', async () => {
    const wider = vi.fn(async () => [costco])
    const { onPick, input } = setup(async () => '1000 Regent Ave W, Winnipeg, MB', wider)
    fireEvent.change(input, { target: { value: 'nothing here' } })
    expect(screen.getByText('No addresses found. Try the street and city.')).toBeTruthy()
    fireEvent.click(screen.getByText('Search Google for nothing here'))
    fireEvent.click(await screen.findByText('Costco Wholesale'))
    fireEvent.click(await screen.findByText('1000 Regent Ave W'))
    expect(wider).toHaveBeenCalledWith('nothing here')
    expect(onPick).toHaveBeenCalledWith(street)
  })

  it('keeps the list open and says why when there is no street address', async () => {
    const { onPick } = setup(async () => {
      throw new Error('Type its street and city.')
    })
    fireEvent.click(screen.getByText('Costco Wholesale'))
    expect(await screen.findByText('Type its street and city.')).toBeTruthy()
    expect(screen.getByText('Costco Wholesale')).toBeTruthy()
    expect(onPick).not.toHaveBeenCalled()
  })
})
