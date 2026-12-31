// Slot usage for a worker pool, as a segmented bar.
const SEGMENTS = 32 // for a pool with more slots than can be drawn one by one

export function CapacityBar({ used, capacity }) {
  const segments = capacity > 0 && capacity <= SEGMENTS ? capacity : SEGMENTS
  const share = capacity ? used / capacity : 0
  // Any use lights at least one segment.
  const on = used ? Math.max(1, Math.round(share * segments)) : 0
  return (
    <div className="capbar" role="meter" aria-valuemin="0" aria-valuemax={capacity} aria-valuenow={used} aria-label={`${used} of ${capacity} slots used`}>
      {Array.from({ length: segments }, (_, i) => <i key={i} className={i < on ? 'on' : ''} />)}
    </div>
  )
}
