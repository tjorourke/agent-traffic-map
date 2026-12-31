// The periodic refresh. expo-background-task runs it through WorkManager on
// Android and BGTaskScheduler on iOS; both treat 15 minutes as "no sooner than",
// and iOS in particular runs it when it sees fit. There is no push: this is the
// only way an alert reaches the phone while the app is closed.
import * as BackgroundTask from 'expo-background-task'
import * as TaskManager from 'expo-task-manager'
import { backgroundSync } from './sync'

export const REFRESH_TASK = 'traffic-refresh'
export const REFRESH_MINUTES = 15

// Defined when the bundle loads, because the system starts the app without a screen to run it.
TaskManager.defineTask(REFRESH_TASK, async () => {
  try {
    await backgroundSync()
    return BackgroundTask.BackgroundTaskResult.Success
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed
  }
})

export async function scheduleRefresh(): Promise<boolean> {
  try {
    const status = await BackgroundTask.getStatusAsync()
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) return false
    await BackgroundTask.registerTaskAsync(REFRESH_TASK, { minimumInterval: REFRESH_MINUTES })
    return true
  } catch {
    // The iOS simulator has no background tasks.
    return false
  }
}
