import { describe, expect, it, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const invokeCommand = vi.fn();
const isIOSRuntime = vi.fn();

vi.mock('@/lib/tauri/commands', () => ({
  invokeCommand: (...args) => invokeCommand(...args),
}));

vi.mock('@/lib/tauri/runtime.js', () => ({
  isIOSRuntime: () => isIOSRuntime(),
}));

vi.mock('@/store/folder', () => ({
  useFolderStore: () => ({ data: { f1: { id: 'f1', name: 'Work', icon: 'folder' } } }),
}));

vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({ workspaces: [{ id: 'w1', name: 'Personal' }] }),
}));

vi.mock('@/store/note', () => ({
  useNoteStore: () => ({
    data: {
      n1: { id: 'n1', title: 'First', updatedAt: 20 },
      // A note that never got an id used to fail the whole batch's arg
      // deserialization (issue #479).
      n2: { title: 'Ghost', updatedAt: 10 },
    },
  }),
}));

async function runSync() {
  const { useShareExtensionSync } = await import(
    '@/composable/useShareExtensionSync'
  );
  useShareExtensionSync();
}

beforeEach(() => {
  setActivePinia(createPinia());
  invokeCommand.mockReset();
  invokeCommand.mockResolvedValue(undefined);
  isIOSRuntime.mockReset();
});

describe('useShareExtensionSync', () => {
  it('does not invoke the App Group commands off iOS (issue #479)', async () => {
    isIOSRuntime.mockReturnValue(false);

    await runSync();

    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it('pushes folders, workspaces and id-carrying notes on iOS', async () => {
    isIOSRuntime.mockReturnValue(true);

    await runSync();

    const calls = invokeCommand.mock.calls.map(([channel, payload]) => [
      channel,
      payload,
    ]);
    const channels = calls.map(([channel]) => channel);
    expect(channels).toContain('sync_folders_to_extension');
    expect(channels).toContain('sync_workspaces_to_extension');
    expect(channels).toContain('sync_notes_to_extension');

    const notesCall = calls.find(([channel]) => channel === 'sync_notes_to_extension');
    expect(notesCall[1].notes).toEqual([
      { id: 'n1', title: 'First', updatedAt: 20, updated_at: 20 },
    ]);
  });

  it('keeps a rejected sync out of the unhandled-rejection handler', async () => {
    isIOSRuntime.mockReturnValue(true);
    invokeCommand.mockRejectedValue(new Error('invalid args'));

    await runSync();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(invokeCommand).toHaveBeenCalled();
  });
});
