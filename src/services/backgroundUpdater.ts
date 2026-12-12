import { Platform } from 'react-native';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { AutoUpdateService } from './updater';
import { NotificationService } from './notifications';

export const BACKGROUND_UPDATE_TASK = 'DINANK_AUTO_UPDATE_CHECK';
const CHECK_INTERVAL_MINUTES = 6 * 60; // Minimum 6 hours between background OS checks

/**
 * Define the background update check task in global module scope so Android WorkManager
 * can spin up headless JS, check GitHub for a newer version, and push a system notification.
 */
if (Platform.OS !== 'web') {
  try {
    if (!TaskManager.isTaskDefined(BACKGROUND_UPDATE_TASK)) {
      TaskManager.defineTask(BACKGROUND_UPDATE_TASK, async () => {
        try {
          const info = await AutoUpdateService.checkForUpdates(true);
          if (!info.checkFailed && info.hasUpdate) {
            await NotificationService.notifyAppUpdateAvailable(info);
          }
          return BackgroundTask.BackgroundTaskResult.Success;
        } catch (error) {
          return BackgroundTask.BackgroundTaskResult.Failed;
        }
      });
    }
  } catch (e) {
    // Safe fallback if TaskManager is unavailable in unsupported runtime
  }
}

/**
 * Register the periodic background update task with OS WorkManager / BGTaskScheduler.
 */
export async function registerBackgroundUpdateTask(): Promise<boolean> {
  if (Platform.OS === 'web') return false;

  try {
    const [taskAvailable, bgStatus] = await Promise.all([
      TaskManager.isAvailableAsync(),
      BackgroundTask.getStatusAsync(),
    ]);

    if (!taskAvailable || bgStatus !== BackgroundTask.BackgroundTaskStatus.Available) {
      return false;
    }

    const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_UPDATE_TASK);
    if (!alreadyRegistered) {
      await BackgroundTask.registerTaskAsync(BACKGROUND_UPDATE_TASK, {
        minimumInterval: CHECK_INTERVAL_MINUTES,
      });
    }
    return true;
  } catch (error) {
    return false;
  }
}
