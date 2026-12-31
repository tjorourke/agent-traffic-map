// The switch for background MCP discovery and keepalive calls. It always says
// how many it is holding back.
import { num } from './lib.js'

export default function NoisePill({ noise, count }) {
  if (!noise || (!count && noise.party)) return null
  return (
    <button type="button" className={`noise-pill${noise.hide ? ' on' : ''}`} aria-pressed={noise.hide} onClick={() => noise.set(!noise.hide)}
      title="tools/list, prompts/list, resources/list, server/discover, subscriptions/listen, initialize and ping. Refused or failed calls are never hidden.">
      {noise.hide ? 'Hiding' : 'Showing'} {num(count)} discovery/keepalive {count === 1 ? 'call' : 'calls'}
    </button>
  )
}
