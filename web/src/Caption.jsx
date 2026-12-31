// The caption band: the step on screen, readable from the back of a room, with
// its verdict as a small mark beside the words.
import { friendly } from './lib.js'
import { VERBATIM } from './story.js'
import IdDot from './Identity.jsx'

const MARK = { ok: 'M5 12.500l4.500 4.500L19 7.500', blocked: 'M6.500 6.500l11 11M17.500 6.500l-11 11', error: 'M12 6v7M12 17.500v.01', lifecycle: 'M12 6v6l4 2.500', idle: 'M6 12h12' }

export default function Caption({ beat, index, count, idle, note, present }) {
  const tone = beat?.outcome || 'idle'
  const denied = tone === 'blocked'
  const name = (n) => (VERBATIM.has(n) ? n : friendly(n, present))
  return (
    <div className={`caption ${tone}`} role="status" aria-live="polite" data-outcome={tone}>
      <span className="cap-mark" key={`${index}:${tone}`} aria-hidden="true"><svg viewBox="0 0 24 24"><path d={MARK[tone] || MARK.idle} /></svg></span>
      <div className="cap-text">
        {!beat ? <p className="cap-who"><strong>{idle}</strong></p> : (
          <>
            <p className="cap-who"><IdDot name={beat.agent} /><strong>{name(beat.agent)}{beat.target && <> <i aria-label="to">→</i> {name(beat.target)}</>}</strong></p>
            <p className="cap-why">
              <span title={beat.phrase}>{beat.phrase}</span>
              {beat.bypass && <span className="bypass-chip" data-bypass-step>Bypassed agentgateway</span>}
              {denied && <b><code>{beat.policy}</code>{beat.reason}</b>}
            </p>
          </>
        )}
      </div>
      {note}
      {beat && <em className="cap-verdict">{beat.verdict}</em>}
      {count > 0 && <span className="stepno">Step <b>{index + 1}</b>/{count}</span>}
    </div>
  )
}
