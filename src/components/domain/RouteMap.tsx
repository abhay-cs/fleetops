// Route map for one unit: line (simplified in the Worker), trip start/end, stops, fuel-ups (red when flagged).
// MapLibre + OpenFreeMap vector tiles (free, no key; attribution is shown by MapLibre).
import { LngLatBounds, Map as MLMap, Marker, NavigationControl, Popup, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// MapLibre v6 runs tile work in a module worker that imports a shared chunk. Vite's dependency pre-bundling loses
// its default URL, so bundle the worker explicitly and point MapLibre at it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { useEffect, useRef, useState } from 'react'
import type { UnitRoute } from '@shared/types'

/** A planned dispatch route: origin → (port) → destination, drawn instead of a Samsara route. */
export interface PlannedRoute {
  line: [number, number][]
  /** A stop's `n` is its number on the route (pickup = 1). */
  points: { kind: 'start' | 'end' | 'port' | 'stop'; lon: number; lat: number; label: string; n?: number }[]
}
import { useTheme } from '~/lib/theme'

setWorkerUrl(workerUrl)

const STYLE = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
}

/** MapLibre only understands rgb/hex/hsl; theme tokens are oklch (some relative). Resolve through a 1px canvas. */
function cssColorToRgb(cssVar: string, fallback: string): string {
  try {
    const probe = document.createElement('span')
    probe.style.color = `var(${cssVar})`
    document.body.appendChild(probe)
    const resolved = getComputedStyle(probe).color
    probe.remove()
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    if (!ctx) return fallback
    ctx.fillStyle = fallback
    ctx.fillStyle = resolved
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${g}, ${b})`
  } catch {
    return fallback
  }
}

const fmtTime = (iso: string) => new Date(iso).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Winnipeg' })

function pin(kind: 'start' | 'end' | 'fuel' | 'fuel-flag' | 'port' | 'stop', label: string, n?: number) {
  if (n != null) {
    // A numbered stop (orders with stops): green number for the pickup, dark for the delivery, accent in between.
    const el = document.createElement('button')
    el.type = 'button'
    el.setAttribute('aria-label', label)
    el.title = label
    const bg = kind === 'start' ? 'var(--status-approved)' : kind === 'end' ? 'var(--foreground)' : 'var(--accent)'
    el.style.cssText = `width:20px;height:20px;border-radius:999px;border:2px solid var(--surface);background:${bg};box-shadow:0 1px 4px rgb(0 0 0/.35);display:grid;place-items:center;color:white;font:700 10.5px/1 var(--font-body);cursor:pointer`
    el.textContent = String(n)
    return el
  }
  const el = document.createElement('button')
  el.type = 'button'
  el.setAttribute('aria-label', label)
  el.title = label
  const colour = kind === 'start' ? 'var(--status-approved)' : kind === 'end' ? 'var(--foreground)' : kind === 'fuel' ? 'var(--series-3)' : kind === 'port' ? 'var(--status-info)' : 'var(--status-error)'
  el.style.cssText = `width:${kind.startsWith('fuel') ? 22 : 14}px;height:${kind.startsWith('fuel') ? 22 : 14}px;border-radius:999px;border:2px solid var(--surface);background:${colour};box-shadow:0 1px 4px rgb(0 0 0/.35);display:grid;place-items:center;color:white;font:700 11px/1 var(--font-body);cursor:pointer`
  if (kind.startsWith('fuel')) el.textContent = kind === 'fuel-flag' ? '!' : '⛽'
  return el
}

const EMPTY_LINE = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: [] as [number, number][] } }
const EMPTY_POINTS = { type: 'FeatureCollection' as const, features: [] }

/**
 * The map is created once per theme and shown immediately (centred on Winnipeg); the route is drawn into it when the
 * data arrives, by swapping source data and markers. No rebuild, so no flash when the window changes.
 */
export default function RouteMap({ route, plan, className }: { route?: UnitRoute; plan?: PlannedRoute | null; className?: string }) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MLMap | null>(null)
  const [ready, setReady] = useState(false)
  const { theme } = useTheme()

  // 1. Base map
  useEffect(() => {
    if (!container.current) return
    const accent = cssColorToRgb('--series-1', '#2446c7')
    const map = new MLMap({ container: container.current, style: STYLE[theme], attributionControl: { compact: true, customAttribution: 'Address points: Geocodio' }, center: [-97.14, 49.9], zoom: 5 })
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    map.on('load', () => {
      map.addSource('route', { type: 'geojson', data: EMPTY_LINE })
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', paint: { 'line-color': theme === 'dark' ? '#000' : '#fff', 'line-width': 7, 'line-opacity': 0.8 }, layout: { 'line-join': 'round', 'line-cap': 'round' } })
      map.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': accent, 'line-width': 3.5 }, layout: { 'line-join': 'round', 'line-cap': 'round' } })
      map.addSource('stops', { type: 'geojson', data: EMPTY_POINTS })
      map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'minutes'], 10, 4, 600, 9], 'circle-color': theme === 'dark' ? '#cbd5e1' : '#475569', 'circle-stroke-color': theme === 'dark' ? '#0f172a' : '#fff', 'circle-stroke-width': 1.5, 'circle-opacity': 0.85 } })
      mapRef.current = map
      setReady(true)
    })
    return () => {
      setReady(false)
      mapRef.current = null
      map.remove()
    }
  }, [theme])

  // 2. Route data (when it arrives or the window changes)
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !route) return
    ;(map.getSource('route') as GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.line } })
    ;(map.getSource('stops') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: route.stops.map((s) => ({ type: 'Feature', properties: { minutes: s.minutes }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })),
    })
    const markers: Marker[] = []
    for (const t of route.trips) {
      if (t.startLat != null && t.startLon != null)
        markers.push(new Marker({ element: pin('start', `Trip start ${fmtTime(t.start)}`) }).setLngLat([t.startLon, t.startLat]).setPopup(new Popup({ offset: 12 }).setText(`Start ${fmtTime(t.start)}${t.startPlace ? ` · ${t.startPlace}` : ''}`)).addTo(map))
      if (t.end && t.endLat != null && t.endLon != null)
        markers.push(new Marker({ element: pin('end', `Trip end ${fmtTime(t.end)}`) }).setLngLat([t.endLon, t.endLat]).setPopup(new Popup({ offset: 12 }).setText(`End ${fmtTime(t.end)}${t.endPlace ? ` · ${t.endPlace}` : ''}${t.distanceKm != null ? ` · ${t.distanceKm} km` : ''}`)).addTo(map))
    }
    for (const f of route.fuelUps) {
      if (f.lat == null || f.lon == null) continue
      const text = `Fuel-up ${fmtTime(f.at)}: ${Math.round(f.fromPercent)}% → ${Math.round(f.toPercent)}%${f.litres != null ? ` (≈${f.litres} L)` : ''}${f.flag ? ' · a fuel entry near this time was flagged (card used elsewhere?)' : ''}`
      markers.push(new Marker({ element: pin(f.flag ? 'fuel-flag' : 'fuel', text) }).setLngLat([f.lon, f.lat]).setPopup(new Popup({ offset: 14 }).setText(text)).addTo(map))
    }
    const pts = [...route.line, ...route.fuelUps.filter((f) => f.lon != null).map((f) => [f.lon!, f.lat!] as [number, number])]
    if (pts.length) {
      const b = pts.reduce((acc, p) => acc.extend(p), new LngLatBounds(pts[0]!, pts[0]!))
      map.fitBounds(b, { padding: 48, maxZoom: 11, duration: 300 })
    }
    return () => markers.forEach((m) => m.remove())
  }, [route, ready])

  // 3. Planned route (dispatch): line + origin / port / destination pins.
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || route) return
    ;(map.getSource('route') as GeoJSONSource | undefined)?.setData(plan ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: plan.line } } : EMPTY_LINE)
    if (!plan) return
    const markers = plan.points.map((p) => new Marker({ element: pin(p.kind, p.label, p.n) }).setLngLat([p.lon, p.lat]).setPopup(new Popup({ offset: 12 }).setText(p.label)).addTo(map))
    const pts: [number, number][] = [...plan.line, ...plan.points.map((p) => [p.lon, p.lat] as [number, number])]
    if (pts.length) {
      const b = pts.reduce((acc, p) => acc.extend(p), new LngLatBounds(pts[0]!, pts[0]!))
      map.fitBounds(b, { padding: 40, maxZoom: 9, duration: 300 })
    }
    return () => markers.forEach((m) => m.remove())
  }, [plan, route, ready])

  return <div ref={container} className={className} role="region" aria-label="Route map" />
}
