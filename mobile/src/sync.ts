// One refresh: ask the server, raise a notification for anything new, hand the
// result to the widgets. The app in the foreground, the background task and the
// Android widget task all come through here, so they cannot disagree.
import { baseUrl, fetchStatus, type Connection } from './shared/client'
import type { Snapshot } from './shared/model'
import { alertsToNotify, seenOf } from './shared/rules'
import { sample } from './shared/sample'
import { loadLast, loadSeen, loadSettings, saveLast, saveSeen, usesSample } from './storage'
import { raiseAlert } from './notify'
import { publishToWidgets } from './widgets/publish'

let running: Promise<Snapshot> | null = null

/** Two refreshes at once would both see the same new alert and raise it twice, so the second waits for the first. */
export function sync(c: Connection): Promise<Snapshot> {
  running ??= once(c).finally(() => { running = null })
  return running
}

async function once(c: Connection): Promise<Snapshot> {
  const snapshot = await fetchStatus(c, { alerts: 30, fleet: true })
  const server = baseUrl(c.serverUrl)
  const fresh = alertsToNotify(await loadSeen(), snapshot, server)
  // Remembered before anything is raised: if the app dies half way, an alert is missed rather than repeated.
  await saveSeen(seenOf(snapshot, server))
  await saveLast(snapshot)
  for (const a of fresh) await raiseAlert(a).catch(() => false)
  await publishToWidgets(snapshot)
  return snapshot
}

/**
 * A refresh with nobody watching: the background task and the widget task.
 * Returns what the widgets should show, and never throws.
 */
export async function backgroundSync(): Promise<Snapshot> {
  const settings = await loadSettings().catch(() => null)
  if (!settings || usesSample(settings)) {
    return sample(settings && settings.demo !== 'off' ? settings.demo : 'healthy')
  }
  try {
    return await sync(settings)
  } catch {
    return (await loadLast()) ?? sample('healthy')
  }
}
