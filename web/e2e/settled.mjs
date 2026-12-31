// Browser test synchronisation after a resize or a change to the page.
const ignoreTimeout = e => { if (e.name !== 'TimeoutError') throw e }

// Infinite traffic animations never end, so only finite animations and transitions are checked.
export async function settled(page, timeout = 10000) {
  const deadline = Date.now() + timeout
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    // Hidden frames do not draw, and are not measured here.
    if (frame !== page.mainFrame()) {
      const visible = await frame.frameElement().then(async el => { try { return await el.isVisible() } finally { await el.dispose() } }).catch(() => false)
      if (!visible) continue
    }
    const left = deadline - Date.now()
    if (left <= 0) return false
    try {
      const handle = await frame.waitForFunction(() => {
        if (!document.body) return true
        void document.body.offsetHeight // Flush pending style changes so that new transitions exist.
        const moving = document.getAnimations().some(a => {
          if (!a.effect || (a.playState !== 'running' && !a.pending)) return false
          if (a.playState === 'paused') return false
          return Number.isFinite(a.effect.getComputedTiming().endTime)
        })
        const exploding = typeof XP !== 'undefined' && XP.items && XP.items.svg?.isConnected && XP.t !== (XP.on ? 1 : 0)
        const root = document.documentElement
        const stage = document.getElementById('stage')
        const resizing = stage && root.style.getPropertyValue('--dy') !== '' && root.classList.contains('narrow') !== (innerWidth < 1100)
        const key = '__e2eSettledFrames'
        if (moving || exploding || resizing) { window[key] = 0; return false }
        window[key] = (window[key] || 0) + 1
        if (window[key] < 2) return false
        window[key] = 0
        return true
      }, null, { timeout: left, polling: 50 })
      await handle.dispose()
    } catch (e) {
      // Keep the original assertion and its diagnostic message if the page never settles.
      if (e.name === 'TimeoutError') { console.log('warn settle timed out in ' + page.url()); return false }
      if (frame.isDetached() || page.isClosed()) continue
      if (/Execution context was destroyed|Cannot find context|navigat/i.test(e.message)) continue
      throw e
    }
  }
  return true
}

// Keep the previous interval for data requests, then also wait for rendering to settle.
export async function waitSettled(page, ms = 0) {
  if (ms) await page.waitForTimeout(ms)
  await settled(page)
}

export async function resizeTo(page, width, height) {
  await page.setViewportSize({ width, height })
  await page.waitForFunction(([w, h]) => {
    const root = document.documentElement, stage = document.getElementById('stage')
    if (innerWidth !== w || innerHeight !== h || !stage) return false
    const narrow = w < 1100
    if (root.classList.contains('narrow') !== narrow) return false
    let W = w, H = h
    if (!narrow) {
      const k = Math.min(w / 1920, h / 1080)
      H = Math.max(1080, Math.round(h / k))
      W = Math.max(1920, Math.round(w / k))
    }
    return parseFloat(stage.style.width) === W && parseFloat(stage.style.height) === H &&
      (!narrow || root.style.getPropertyValue('--dy') === '0px')
  }, [width, height], { timeout: 10000 }).catch(ignoreTimeout)
  await settled(page)
}
