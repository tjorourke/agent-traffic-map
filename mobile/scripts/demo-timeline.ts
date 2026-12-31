// Prints the finance demo's widget timeline, as the app would leave it in the
// App Group when Play is pressed. Fed to `.build/render-widgets demo` to draw
// the widget at each step with the widget's own code.
//   npx tsx scripts/demo-timeline.ts > /tmp/demo-timeline.json
import { demoPlan, startClock } from '../src/shared/demo'

const now = Date.now()
const { entries, until } = demoPlan(startClock(1, now), now)
console.log(JSON.stringify({ entries, until }))
