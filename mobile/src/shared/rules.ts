// What a refresh should tell the person about. Pure, so it is tested without a phone.
import type { Alert, Health, Snapshot } from './model'

/** What the phone remembers between refreshes. */
export interface Seen {
  cursor: number
  health: Health
  /** The server the cursor belongs to. Another server counts from its own zero. */
  server: string
}

export const seenOf = (s: Snapshot, server: string): Seen => ({ cursor: s.cursor, health: s.health, server })

const RANK: Record<Health, number> = { healthy: 0, warning: 1, incident: 2 }

/** At most this many notifications from one refresh, so a bad hour is not a wall of banners. */
export const MAX_NOTIFICATIONS = 3

/**
 * The alerts to raise a notification for: open ones the server issued since the
 * last refresh. The first refresh against a server raises nothing, because the
 * person has only just connected and is looking at the list.
 */
export function alertsToNotify(prev: Seen | null, s: Snapshot, server: string): Alert[] {
  if (!prev || prev.server !== server) return []
  // The server's numbers went backwards: its outbox was reset. Start again from what it has now.
  if (s.cursor < prev.cursor) return []
  return s.alerts
    .filter((a) => !a.resolved && a.seq > prev.cursor)
    .sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.seq - a.seq)
    .slice(0, MAX_NOTIFICATIONS)
}

export type Change = 'none' | 'worse' | 'better'

/** How the overall state moved, which decides the haptic. */
export function change(prev: Health | undefined, next: Health): Change {
  if (!prev || prev === next) return 'none'
  return RANK[next] > RANK[prev] ? 'worse' : 'better'
}

/** Dots on the traffic strip for a call rate: one for any traffic at all, six when busy. */
export function dotsFor(callsLastMinute: number): number {
  if (callsLastMinute <= 0) return 0
  return Math.min(6, Math.max(1, Math.ceil(callsLastMinute / 12)))
}

/** Red sparks alongside them: none without a denial in the last minute, at most two. */
export function sparksFor(deniedLastMinute: number, callsLastMinute: number): number {
  if (deniedLastMinute <= 0 || callsLastMinute <= 0) return 0
  return deniedLastMinute >= 5 ? 2 : 1
}
