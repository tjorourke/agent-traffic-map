// The playback scrubber: one track, filled to the current step, with a red mark
// at every denied step.
export default function Scrub({ steps, index, seek, label }) {
  const last = Math.max(0, steps.length - 1)
  const at = (i) => `calc(10px + (100% - 20px) * ${i / (last || 1)})`
  return (
    <span className="scrubwrap">
      <span className="track" aria-hidden="true"><i style={{ width: at(index) }} /></span>
      <span className="ticks" aria-hidden="true">
        {steps.map((s, i) => (s.outcome === 'blocked' ? <i key={s.key} data-denied={i} style={{ left: at(i) }} /> : null))}
      </span>
      <input type="range" className="scrub" min="0" max={last} value={index} disabled={!steps.length} aria-label={label} onChange={(e) => seek(Number(e.target.value))} />
    </span>
  )
}
