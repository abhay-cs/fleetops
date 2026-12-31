// Unit conversions shared by the Worker and the SPA. Arithmetic like this lives in code, never in a model.
export const KM_PER_MILE = 1.609344
export const LITRES_PER_US_GALLON = 3.785411784

/** Trip and report miles: the exact factor (the fleet's sheets use 0.62, about 0.2 % low). */
export const kmToMiles = (km: number) => km / KM_PER_MILE

export type VolumeUnit = 'L' | 'gal'

/** Quantity as written on paper (US stops in gallons, Canadian in litres) to litres. */
export const toLitres = (qty: number, unit: VolumeUnit) => (unit === 'gal' ? qty * LITRES_PER_US_GALLON : qty)
