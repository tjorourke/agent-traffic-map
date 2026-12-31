import { FINANCE_DISPLAY_AGENTS as AGENTS, FINANCE_DUPLICATE, FINANCE_INSTANCES, financeAgentName, financeInstance, financeSteps } from './finance.js'

// The same browser-only events used by Replay, rendered under the existing navigation.
window.showFinance = () => {
  if (document.getElementById('finance')) return
  const previous = location.pathname + location.search + location.hash
  const steps = financeSteps(Date.now())
  let index = 0
  let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches
  const section = document.createElement('section')
  section.id = 'finance'
  section.innerHTML = `<header class="row sp"><div><h1>Finance story</h1><p class="muted">Simulated traffic · ${AGENTS.length} agents sharing ${steps[0].sim.slots.length} sandbox slots</p></div>
    <div class="row"><button class="fx-btn" data-step="-1">Previous</button><button class="fx-btn primary" data-play></button>
    <button class="fx-btn" data-step="1">Next</button><button class="fx-btn" data-story-view="flow">Simulated Flow</button><button class="fx-btn" data-story-view="exploded">Simulated Exploded</button>
    <button class="fx-btn" data-finish>Back to Overview</button></div></header>
    <div class="story-layout"><article class="glass"><div class="cap">Sandbox activity</div><h2 data-capacity></h2><div class="slot-meter"></div><div class="story-agents"></div></article>
    <div class="story-centre"><article class="glass story-current"></article><article class="glass story-details"></article></div>
    <article class="glass"><div class="cap">Recent activity</div><ol></ol></article></div>`
  const find = selector => section.querySelector(selector)
  const render = () => {
    const step = steps[index], event = step.events[0], { slots, life } = step.sim
    const blocked = step.outcome === 'blocked'
    find('[data-play]').textContent = playing ? 'Pause' : 'Play'
    find('[data-capacity]').textContent = `${slots.filter(Boolean).length} of ${slots.length} slots in use`
    find('.slot-meter').innerHTML = slots.map(a => `<i class="${a ? 'used' : ''}"></i>`).join('')
    find('.story-agents').innerHTML = FINANCE_INSTANCES.map(instance => {
      const members = AGENTS.filter(a => financeInstance(a) === instance)
      const clash = members.some(a => AGENTS.some(b => b !== a && financeInstance(b) !== instance && financeAgentName(b) === financeAgentName(a)))
      return `<div class="story-instance" data-finance-instance="${instance}"><div class="row sp story-instance-head"><b>${instance}</b>${clash ? '<span class="story-clash">name clash</span>' : ''}</div>` +
        members.map(a => `<div class="row sp ${a === step.agent ? 'current' : ''}" data-finance-agent="${a}"><b>${financeAgentName(a)}</b><small>${(a === FINANCE_DUPLICATE ? 'Suspended' : life[a].state)}</small></div>`).join('') + '</div>'
    }).join('')
    find('.story-current').innerHTML = `<div class="row sp"><span class="cap">Step ${index + 1} of ${steps.length}</span><b class="fx-chip ${blocked ? 'bad' : 'ok'}">${blocked ? 'Blocked' : step.story}</b></div>
      <h2>${financeAgentName(step.agent)}</h2><p>${step.caption}</p>
      <div class="story-path"><b>${financeAgentName(step.agent)} · ${financeInstance(step.agent)}</b><span>↓</span>${step.story === 'agentgateway' ? '<b class="gateway">agentgateway</b><span>↓</span>' : ''}<b>${event.target || step.story}</b></div>`
    find('.story-details').innerHTML = '<div class="cap">Request details</div>' +
      [['kagent instance', financeInstance(step.agent)], ['Activity', step.story], ['Outcome', event.reason || event.lifecycle || event.verdict], ['Authentication', event.auth], ['Policy', event.policy], ['Tool', event.tool], ['Tokens', event.tokens?.toLocaleString('en-GB')], ['Duration', event.latencyMs && event.latencyMs + ' ms']]
        .filter(([,v]) => v && v !== '0').map(([k,v]) => `<div class="row sp"><span class="muted">${k}</span><b>${v}</b></div>`).join('')
    find('ol').innerHTML = steps.slice(Math.max(0,index - 8), index + 1).reverse().map(s => `<li><b>${financeAgentName(s.agent)} · ${financeInstance(s.agent)}</b><p class="${s.outcome === 'blocked' ? 'bad' : 'muted'}">${s.caption}</p></li>`).join('')
  }
  const advance = n => { index = (index + steps.length + n) % steps.length; render() }
  const timer = setInterval(() => { if (playing && !document.hidden) advance(1) }, 3200)
  const escape = e => { if (e.key === 'Escape' && !document.querySelector('#helppanel,.modal')) window.endFinance() }
  window.endFinance = () => {
    clearInterval(timer)
    removeEventListener('keydown', escape)
    section.remove()
    document.documentElement.classList.remove('in-finance')
    history.replaceState(null, '', previous.includes('story=finance') ? location.pathname + '?fleet=5' : previous)
    window.endFinance = null
    document.querySelector('[data-story]')?.focus({ preventScroll: true })
  }
  section.addEventListener('click', e => {
    if (e.target.hasAttribute('data-finish')) return window.endFinance()
    if (e.target.dataset.storyView) {
      const view = e.target.dataset.storyView
      window.endFinance()
      window.dispatchEvent(new CustomEvent('finance-topology', { detail: view }))
      return
    }
    if (e.target.hasAttribute('data-play')) { playing = !playing; render() }
    if (e.target.dataset.step) { playing = false; advance(+e.target.dataset.step) }
  })
  addEventListener('keydown', escape)
  render()
  document.getElementById('stage').insertBefore(section, document.getElementById('layers'))
  document.documentElement.classList.add('in-finance')
  history.replaceState(null, '', location.pathname + '?story=finance')
  find('[data-play]').focus({ preventScroll: true })
}
window.dispatchEvent(new Event('finance-ready'))
