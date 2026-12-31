// Distance and routing behind one function, so the provider can be swapped without touching the rest of the app.
// The real provider (OpenRouteService HGV profile or similar) is still open: customer addresses would leave our
// systems, so it needs the data-residency check first. Until then: a straight-line estimate.
import { laneKey } from './dispatch'
import type { Location, RoutePlan } from './types'

type Point = Pick<Location, 'lat' | 'lon'>

export interface RouteOptions {
  /** Stay inside the origin's country: set for lanes with both ends in Canada, which must not detour through the US. */
  avoidBorders?: boolean
}

export interface RouteProvider {
  name: string
  /** `provider` names what actually produced the route when it differs from `name` (a fallback or a variant). */
  route(points: Point[], opts?: RouteOptions): Promise<{ km: number; minutes: number | null; line: [number, number][]; provider?: string }>
}

/** Try the real provider; if it fails, use the backup and say so (the plan's `provider` is the backup's name). */
export function withFallback(primary: RouteProvider, backup: RouteProvider, onError?: (err: unknown) => void): RouteProvider {
  return {
    name: primary.name,
    async route(points, opts) {
      try {
        return await primary.route(points, opts)
      } catch (err) {
        onError?.(err)
        return { ...(await backup.route(points, opts)), provider: backup.name }
      }
    },
  }
}

/** A lane with both ends in Canada (and so no border crossing) is routed without leaving Canada. */
export function staysInCanada(origin: Pick<Location, 'country'>, destination: Pick<Location, 'country'>): boolean {
  return origin.country === 'CA' && destination.country === 'CA'
}

export function haversineKm(a: Point, b: Point): number {
  const R = 6371
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** Road distance is about 1.2 × straight-line on prairie and interstate lanes; a stand-in, labelled as an estimate. */
export const ROAD_FACTOR = 1.2
const AVG_KMH = 80

/** Synchronous straight-line estimate through each point in order, whole km. */
export function estimateKm(points: Point[]): number {
  let km = 0
  for (let i = 1; i < points.length; i++) km += haversineKm(points[i - 1]!, points[i]!) * ROAD_FACTOR
  return Math.round(km)
}

export const estimateProvider: RouteProvider = {
  name: 'Estimate (straight line × 1.2)',
  async route(points) {
    const km = estimateKm(points)
    return { km, minutes: Math.round((km / AVG_KMH) * 60), line: points.map((p) => [p.lon, p.lat]) }
  },
}

/** Where routes are cached: the route_cache table in the Worker (a Map in tests). Either may be async. */
export interface RouteStore {
  get(key: string): RoutePlan | undefined | Promise<RoutePlan | undefined>
  set(key: string, plan: RoutePlan): unknown
}

/**
 * distance(origin, destination, port?) with a cache keyed like lanes: most trips repeat, so only new combinations
 * reach the provider.
 */
export function createRouter(provider: RouteProvider, store: RouteStore = new Map<string, RoutePlan>(), now: () => string = () => new Date().toISOString()) {
  return async function distance(
    origin: Point & Pick<Location, 'id' | 'country'>,
    destination: Point & Pick<Location, 'id' | 'country'>,
    port?: (Point & { id: string }) | null,
  ): Promise<RoutePlan> {
    const key = laneKey(origin.id, destination.id, port?.id)
    const hit = await store.get(key)
    if (hit) return { ...hit, cached: true }
    const points = port ? [origin, port, destination] : [origin, destination]
    const r = await provider.route(points, staysInCanada(origin, destination) ? { avoidBorders: true } : undefined)
    const plan: RoutePlan = { key, km: r.km, minutes: r.minutes, line: r.line, provider: r.provider ?? provider.name, cached: false, fetchedAt: now() }
    await store.set(key, plan)
    return plan
  }
}
