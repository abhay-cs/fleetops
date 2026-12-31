// Lenient schemas for the Samsara responses we use: unknown fields pass through, the fields we rely on are checked.
// Shapes follow developers.samsara.com; anything uncertain is optional and handled where it's read.
import { z } from 'zod'

const timed = <T extends z.ZodType>(value: T) => z.looseObject({ time: z.string(), value })

export const vehicle = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  vin: z.string().optional(),
  licensePlate: z.string().optional(),
  make: z.string().optional(),
  model: z.string().optional(),
  year: z.union([z.string(), z.number()]).optional(),
})
export type SamsaraVehicle = z.infer<typeof vehicle>

export const gpsPoint = z.looseObject({
  time: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  headingDegrees: z.number().optional(),
  speedMilesPerHour: z.number().optional(),
  reverseGeo: z.looseObject({ formattedLocation: z.string().optional() }).optional(),
})

/** Latest-stats row: each requested type is a single timed value. */
export const statsSnapshot = z.looseObject({
  id: z.string(),
  obdOdometerMeters: timed(z.number()).optional(),
  gpsDistanceMeters: timed(z.number()).optional(),
  obdEngineSeconds: timed(z.number()).optional(),
  syntheticEngineSeconds: timed(z.number()).optional(),
  fuelPercents: timed(z.number()).optional(),
  engineStates: timed(z.string()).optional(),
  gps: gpsPoint.optional(),
  faultCodes: z.looseObject({ time: z.string() }).optional(),
})
export type StatsSnapshot = z.infer<typeof statsSnapshot>

/** History row: each requested type is a time series. */
export const statsHistory = z.looseObject({
  id: z.string(),
  obdOdometerMeters: z.array(timed(z.number())).optional(),
  gpsDistanceMeters: z.array(timed(z.number())).optional(),
  obdEngineSeconds: z.array(timed(z.number())).optional(),
  fuelPercents: z.array(timed(z.number())).optional(),
  gps: z.array(gpsPoint).optional(),
})
export type StatsHistory = z.infer<typeof statsHistory>

export const fuelEnergyReport = z.looseObject({
  vehicle: z.looseObject({ id: z.string() }),
  distanceTraveledMeters: z.number().optional(),
  fuelConsumedMl: z.number().optional(),
  engineIdleTimeDurationMs: z.number().optional(),
  engineRunTimeDurationMs: z.number().optional(),
})
export type FuelEnergyReport = z.infer<typeof fuelEnergyReport>

export const iftaVehicleReport = z.looseObject({
  vehicle: z.looseObject({ id: z.string() }),
  jurisdictions: z
    .array(z.looseObject({ jurisdiction: z.string(), totalMeters: z.number().optional(), taxableMeters: z.number().optional() }))
    .optional(),
})
export type IftaVehicleReport = z.infer<typeof iftaVehicleReport>

const place = z.looseObject({
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  // Samsara returns a structured address on trips (city/state/pointOfInterest); older shapes had formattedAddress.
  address: z
    .looseObject({ formattedAddress: z.string().optional(), name: z.string().optional(), pointOfInterest: z.string().optional(), city: z.string().optional(), state: z.string().optional() })
    .optional(),
})

export const trip = z.looseObject({
  asset: z.looseObject({ id: z.string() }).optional(),
  tripStartTime: z.string(),
  tripEndTime: z.string().optional().nullable(),
  startLocation: place.optional(),
  endLocation: place.optional(),
  finalDistanceMeters: z.number().optional().nullable(),
  completionStatus: z.string().optional(),
})
export type SamsaraTrip = z.infer<typeof trip>

export const vehicleLocations = z.looseObject({
  id: z.string(),
  locations: z
    .array(
      z.looseObject({
        time: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        heading: z.number().optional(),
        speed: z.number().optional(),
        reverseGeo: z.looseObject({ formattedLocation: z.string().optional() }).optional(),
      }),
    )
    .default([]),
})
export type VehicleLocations = z.infer<typeof vehicleLocations>

export const driverAssignment = z.looseObject({
  driver: z.looseObject({ id: z.string(), name: z.string().optional() }),
  vehicle: z.looseObject({ id: z.string() }),
  startTime: z.string(),
  endTime: z.string().optional().nullable(),
})
export type DriverAssignment = z.infer<typeof driverAssignment>

export const driver = z.looseObject({ id: z.string(), name: z.string().optional() })
export type SamsaraDriver = z.infer<typeof driver>

export const page = z.looseObject({
  data: z.unknown(),
  pagination: z.looseObject({ endCursor: z.string().optional(), hasNextPage: z.boolean().optional() }).optional(),
})
