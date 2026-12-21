import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  beginWorkspaceChange: vi.fn(),
  endWorkspaceChange: vi.fn(),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => mocks,
}));

import { runWorkspaceActivation } from '@/lib/workspace-activation';

describe('runWorkspaceActivation', () => {
  beforeEach(() => {
    mocks.beginWorkspaceChange.mockReset();
    mocks.endWorkspaceChange.mockReset();
  });

  it('gates, runs the native mutation, and reopens settings in order', async () => {
    const calls: string[] = [];
    mocks.beginWorkspaceChange.mockImplementation(async () => {
      calls.push('begin');
    });
    mocks.endWorkspaceChange.mockImplementation(async () => {
      calls.push('end');
    });

    const result = await runWorkspaceActivation(async () => {
      calls.push('action');
      return 'switched';
    });

    expect(result).toBe('switched');
    expect(calls).toEqual(['begin', 'action', 'end']);
  });

  it('reloads the active workspace even when the action rejects', async () => {
    mocks.beginWorkspaceChange.mockResolvedValue(undefined);
    mocks.endWorkspaceChange.mockResolvedValue(undefined);
    const action = vi.fn(async () => {
      throw new Error('workspace switch failed');
    });

    await expect(runWorkspaceActivation(action)).rejects.toThrow(
      'workspace switch failed'
    );
    expect(mocks.beginWorkspaceChange).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(1);
    expect(mocks.endWorkspaceChange).toHaveBeenCalledTimes(1);
  });

  it('does not run the action when the store cannot be gated', async () => {
    mocks.beginWorkspaceChange.mockRejectedValue(new Error('busy'));
    mocks.endWorkspaceChange.mockResolvedValue(undefined);
    const action = vi.fn(async () => 'ran');

    await expect(runWorkspaceActivation(action)).rejects.toThrow('busy');
    expect(action).not.toHaveBeenCalled();
    expect(mocks.endWorkspaceChange).not.toHaveBeenCalled();
  });

  it('propagates a failed end-of-switch reload', async () => {
    mocks.beginWorkspaceChange.mockResolvedValue(undefined);
    mocks.endWorkspaceChange.mockRejectedValue(new Error('reload failed'));

    await expect(
      runWorkspaceActivation(async () => 'done')
    ).rejects.toThrow('reload failed');
  });
});
