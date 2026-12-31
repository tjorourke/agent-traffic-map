// The finance demo's side effects: its notifications and what the widgets show.
// The story itself is in shared/demo.ts; this hands the rest of it to the
// system each time the clock changes (play, pause, speed, restart, stop).
import { cancelDemoNotices, scheduleDemoNotice } from './notify'
import { demoPlan, type DemoClock } from './shared/demo'
import { clearDemoFromWidgets, publishDemoToWidgets } from './widgets/publish'

let chain: Promise<void> = Promise.resolve()

/** One at a time and in order, so a quick pause and play cannot leave a cancelled notification scheduled. */
export function syncStory(clock: DemoClock | null): Promise<void> {
  chain = chain.then(() => apply(clock)).catch(() => {})
  return chain
}

async function apply(clock: DemoClock | null) {
  await cancelDemoNotices(clock === null)
  if (!clock) return clearDemoFromWidgets()
  // Planned after the cancelling, so the times are right however long that took.
  const plan = demoPlan(clock)
  for (const n of plan.notices) await scheduleDemoNotice(n.notice, n.inSeconds).catch(() => false)
  await publishDemoToWidgets({ entries: plan.entries, until: plan.until })
}
