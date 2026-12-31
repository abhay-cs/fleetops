import { Maximize2, RotateCw, ZoomIn, ZoomOut } from 'lucide-react'
import { useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { cn } from '~/lib/utils'

/** Zoom / pan / rotate viewer for a document photo. Wheel or +/- to zoom, drag to pan, R to rotate, 0 to reset. */
export function PhotoViewer({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
  const [zoom, setZoom] = useState(1)
  const [rot, setRot] = useState(0)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const clampZoom = (z: number) => Math.min(5, Math.max(0.5, Math.round(z * 100) / 100))
  const reset = () => {
    setZoom(1)
    setRot(0)
    setPan({ x: 0, y: 0 })
  }

  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 40) return
    e.preventDefault()
    setZoom((z) => clampZoom(z * (e.deltaY < 0 ? 1.12 : 0.89)))
  }
  const onDown = (e: PointerEvent) => {
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
  }
  const onMove = (e: PointerEvent) => {
    if (!drag.current) return
    setPan({ x: drag.current.px + (e.clientX - drag.current.x), y: drag.current.py + (e.clientY - drag.current.y) })
  }

  return (
    <div
      className={cn('relative flex min-h-0 flex-col overflow-hidden rounded-panel border border-line bg-[oklch(22%_0.01_60)]', className)}
      tabIndex={0}
      aria-label={`${alt}. Use plus and minus to zoom, R to rotate, 0 to reset.`}
      onKeyDown={(e) => {
        if (e.key === '+' || e.key === '=') setZoom((z) => clampZoom(z * 1.2))
        else if (e.key === '-') setZoom((z) => clampZoom(z / 1.2))
        else if (e.key.toLowerCase() === 'r') setRot((r) => (r + 90) % 360)
        else if (e.key === '0') reset()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => setZoom((z) => (z > 1.2 ? 1 : 2))}
      >
        {src ? (
          <img
            src={src}
            alt={alt}
            draggable={false}
            className="absolute inset-0 m-auto max-h-full max-w-full select-none"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rot}deg)`, transition: drag.current ? 'none' : 'transform 160ms var(--ease-standard)' }}
          />
        ) : (
          <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white/60">No photo: this record was entered manually or imported from Excel.</p>
        )}
      </div>
      {src && (
        <div className="absolute right-2 bottom-2 flex items-center gap-0.5 rounded-lg bg-black/55 p-0.5 text-white backdrop-blur">
          <ToolButton label="Zoom out" onClick={() => setZoom((z) => clampZoom(z / 1.2))}><ZoomOut /></ToolButton>
          <span className="w-10 text-center text-[11px] tabular">{Math.round(zoom * 100)}%</span>
          <ToolButton label="Zoom in" onClick={() => setZoom((z) => clampZoom(z * 1.2))}><ZoomIn /></ToolButton>
          <ToolButton label="Rotate" onClick={() => setRot((r) => (r + 90) % 360)}><RotateCw /></ToolButton>
          <ToolButton label="Reset view" onClick={reset}><Maximize2 /></ToolButton>
        </div>
      )}
    </div>
  )
}

function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="grid size-7 place-items-center rounded-md hover:bg-white/15 [&_svg]:size-3.5">
      {children}
    </button>
  )
}
