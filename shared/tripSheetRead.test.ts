import { describe, expect, it } from 'vitest'
import { unitForRegion } from './match'
import { amountMinor, checks, fuelLines, litreUnit, normalize, num, parseTripRead, parseWrittenDate, TRIP_PROMPT } from './tripSheetRead'
import { toLitres } from './units'

const c = (value: string | null, confidence = 0.9) => ({ value, confidence })

describe('written dates', () => {
  it('reads ISO, "Jan 02.25" (two-digit year after the day) and day-month-name forms', () => {
    expect(parseWrittenDate('2025-01-02')).toBe('2025-01-02')
    expect(parseWrittenDate('Jan 02.25')).toBe('2025-01-02')
    expect(parseWrittenDate('Jan 2, 2025')).toBe('2025-01-02')
    expect(parseWrittenDate('2 Jan 25')).toBe('2025-01-02')
    expect(parseWrittenDate('02-Jan-2025')).toBe('2025-01-02')
    expect(parseWrittenDate('2025-01-02T10:00:00Z')).toBe('2025-01-02')
  })
  it('never guesses: no year, an impossible day, or an ambiguous day/month is null', () => {
    expect(parseWrittenDate('Jan 02')).toBeNull()
    expect(parseWrittenDate('2025-02-30')).toBeNull()
    expect(parseWrittenDate('03/04/2025')).toBeNull()
    expect(parseWrittenDate('13/04/2025')).toBe('2025-04-13')
    expect(parseWrittenDate('')).toBeNull()
    expect(parseWrittenDate(null)).toBeNull()
  })
})

describe('numbers as written', () => {
  it('strips separators, units and currency; refuses what is not a plain number', () => {
    expect(num('1,234,560 km')).toBe(1234560)
    expect(num('120.50 G')).toBe(120.50)
    expect(num('12O')).toBeNull()
    expect(num(null)).toBeNull()
    expect(amountMinor('$1,204.5')).toBe(120450)
    expect(amountMinor('70.53')).toBe(7053)
    expect(amountMinor('70.5.3')).toBeNull()
    expect(litreUnit('Gal')).toBe('gal')
    expect(litreUnit('ltr')).toBe('L')
    expect(litreUnit('x')).toBeNull()
  })
})

describe('reading the model answer leniently', () => {
  it('turns anything into a complete read: missing fields are blank with confidence 0, nothing throws', () => {
    for (const junk of [null, 'text', 42, [], {}, { stops: 'none', fuel: [1, null, 'x'], truck: { confidence: 'high' } }]) {
      const r = parseTripRead(junk)
      expect(r.truck).toEqual({ value: null, confidence: 0 })
      expect(r.tripNumbers.values).toEqual([])
      expect(r.fuel).toEqual([])
      expect(r.stops).toEqual([])
    }
  })

  it('accepts cells wrapped as {value, confidence} or bare, scales percentages, and lifts front/back', () => {
    const r = parseTripRead({
      front: { tripNumbers: ['1644', ' 1663 '], tripNumbersConfidence: 85, truck: c('7102'), odometerStart: '412,300', fuel: [{ date: c('2026-10-05'), quantity: c('143.3'), unit: c('G'), station: c('TA') }] },
      back: { stops: [{ date: '2026-10-05', city: 'Winnipeg', trailer: 'R5007', confidence: 0.7, flags: ['loaded', 'live load'] }] },
    })
    expect(r.tripNumbers).toEqual({ values: ['1644', '1663'], confidence: 0.85 })
    expect(r.odometerStart).toEqual({ value: '412,300', confidence: null })
    expect(r.fuel[0]!.quantity).toEqual({ value: '143.3', confidence: 0.9 })
    // bare cells take their row's confidence
    expect(r.stops[0]!.trailer).toEqual({ value: 'R5007', confidence: 0.7 })
    expect(r.stops[0]!.marks.values).toEqual(['loaded', 'live load'])
  })

  it('drops rows that are entirely blank, so the review paths line up with what is stored', () => {
    const r = parseTripRead({ fuel: [{ date: null, station: null, quantity: null }, { date: c('2026-10-05'), quantity: c('50') }], stops: [{ city: null }, { city: c('Brandon') }] })
    expect(r.fuel).toHaveLength(1)
    expect(r.stops).toHaveLength(1)
  })

  it('normalize() keeps the spike behaviour: sides lifted, row cells unwrapped', () => {
    const x = normalize({ front: { fuel: [{ quantity: c('9'), unit: c('L') }] }, back: { notes: 'n' } })
    expect(x.fuel).toEqual([{ quantity: '9', unit: 'L' }])
    expect(x.notes).toBe('n')
  })

  it('the production prompt asks for a confidence on every cell', () => {
    expect(TRIP_PROMPT).toContain('TRIP ENVELOPE')
    expect(TRIP_PROMPT).toContain('EVERY field')
  })
})

describe('checks in code', () => {
  const base = parseTripRead({
    odometerStart: c('1000'),
    odometerEnd: c('2200'),
    startDate: c('2026-10-05'),
    endDate: c('2026-10-08'),
    fuel: [{ date: c('2026-10-05'), quantity: c('300'), unit: c('L'), station: c('TA'), region: c('MB') }],
    reefer: [{ date: c('2026-10-06'), quantity: c('40'), unit: c('L'), region: c('MB') }],
  })

  it('works out km, miles and litres: gallons convert with the shared factor', () => {
    const r = checks(
      parseTripRead({
        odometerStart: c('1000'),
        odometerEnd: c('2200'),
        startDate: c('2026-10-05'),
        endDate: c('2026-10-08'),
        fuel: [{ date: c('2026-10-06'), quantity: c('100'), unit: c('gal'), region: c('ND') }, { date: c('2026-10-07'), quantity: c('200'), unit: c('L'), region: c('MB') }],
      }),
    )
    expect(r.km).toBe(1200)
    expect(r.miles).toBe(745.6)
    expect(r.fuelL).toBe(Math.round((toLitres(100, 'gal') + 200) * 10) / 10)
    expect(r.kmPerL).toBe(Math.round((1200 / (toLitres(100, 'gal') + 200)) * 100) / 100)
    expect(r.findings.filter((f) => f.severity !== 'info')).toEqual([])
  })

  it('names the review field of every finding; fuel paths count diesel, then reefer, then DEF', () => {
    const r = checks(parseTripRead({ ...{ odometerStart: c('2000'), odometerEnd: c('1500'), startDate: c('2026-10-08'), endDate: c('2026-10-05') }, fuel: [{ date: c('2026-10-06'), quantity: c('300'), unit: c('L') }], reefer: [{ date: c('2026-10-06'), quantity: c(null), unit: c('L') }, { date: c('2026-10-20'), quantity: c('20'), unit: c('L') }] }))
    const byField = Object.fromEntries(r.findings.map((f) => [f.field, f]))
    expect(byField.odometerEndKm).toMatchObject({ rule: 'odometer_regression', severity: 'error' })
    expect(byField.endDate).toMatchObject({ rule: 'date_out_of_sequence', severity: 'error' })
    expect(byField['fuel.1.qty']).toMatchObject({ rule: 'missing_value', severity: 'error' })
    expect(r.issues).toHaveLength(r.findings.length)
  })

  it('flags a line dated outside the trip, a blank date and a unit that was not written', () => {
    const r = checks(parseTripRead({ odometerStart: c('1'), odometerEnd: c('900'), startDate: c('2026-10-05'), endDate: c('2026-10-08'), fuel: [{ date: c('2026-10-20'), quantity: c('300'), region: c('MB') }, { date: c(null), quantity: c('100'), region: c('ND') }, { date: c('2026-10-06'), quantity: c('50') }] }), { unitForRegion })
    const f = Object.fromEntries(r.findings.map((x) => [x.field, x]))
    expect(f['fuel.0.date']).toMatchObject({ rule: 'fuel_date_outside_trip' })
    expect(f['fuel.1.date']).toMatchObject({ rule: 'missing_value' })
    expect(f['fuel.0.unit']).toMatchObject({ rule: 'fuel_unit_inferred', severity: 'info' }) // Manitoba: litres
    expect(f['fuel.1.unit']).toMatchObject({ rule: 'fuel_unit_inferred', severity: 'info' }) // North Dakota: gallons
    expect(f['fuel.2.unit']).toMatchObject({ rule: 'fuel_unit_inferred', severity: 'warning' }) // no region: assumed litres
  })

  it('questions a fill of under one litre or gallon', () => {
    const r = checks(parseTripRead({ fuel: [{ date: c('2026-10-05'), quantity: c('0.014'), unit: c('G') }, { date: c('2026-10-05'), quantity: c('2.9'), unit: c('G') }] }))
    expect(r.findings.filter((f) => f.rule === 'implausible_quantity').map((f) => f.field)).toEqual(['fuel.0.qty'])
  })

  it('catches implausible efficiency in both directions and a two-truck cell', () => {
    const thirsty = checks({ ...base, odometerEnd: c('1300') })
    expect(thirsty.findings.some((f) => f.rule === 'implausible_efficiency' && /low/.test(f.detail))).toBe(true)
    const frugal = checks({ ...base, odometerEnd: c('5000') })
    expect(frugal.findings.some((f) => f.rule === 'implausible_efficiency' && /high/.test(f.detail))).toBe(true)
    expect(checks({ ...base, truck: c('7102/7107') }).findings.some((f) => f.rule === 'truck_swap' && f.field === 'unit')).toBe(true)
  })

  it('collects trailers, carrying a ditto line down', () => {
    const r = checks(parseTripRead({ stops: [{ city: c('A'), trailer: c('R5007') }, { city: c('B'), trailerDitto: true }, { city: c('C'), trailer: c('R5020') }] }))
    expect(r.trailers).toEqual(['R5007', 'R5020'])
    expect(fuelLines(base).map((l) => [l.kind, l.index])).toEqual([['diesel', 0], ['reefer', 1]])
  })
})
