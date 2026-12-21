import { useSettingsStore } from '@/store/settings';

// Native workspace mutations have to run with the settings write/effect queue
// drained and gated: a queued write must never land in the arriving workspace.
export async function runWorkspaceActivation<T>(
  action: () => Promise<T>
): Promise<T> {
  const settings = useSettingsStore();
  await settings.beginWorkspaceChange();
  try {
    return await action();
  } finally {
    await settings.endWorkspaceChange();
  }
}
