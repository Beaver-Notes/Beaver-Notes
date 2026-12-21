import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const h = vi.hoisted(() => ({
  begin: vi.fn(),
  end: vi.fn(),
  create: vi.fn(),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    beginWorkspaceChange: h.begin,
    endWorkspaceChange: h.end,
  }),
}));

vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => ({
    createWorkspace: h.create,
  }),
}));

vi.mock('@/lib/native/workspaces', () => ({
  getActiveLocalWorkspace: vi.fn(async () => null),
  listLocalWorkspaces: vi.fn(async () => []),
}));

import { useWorkspaceStore } from '@/store/workspace';

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  h.begin.mockResolvedValue(undefined);
  h.end.mockResolvedValue(undefined);
  h.create.mockResolvedValue({
    id: 'ws-new',
    name: 'Projects',
    role: 'owner',
    emoji: '📁',
    color: '#fff',
    orgId: 'org-1',
  });
});

describe('workspace store create', () => {
  it('creates an empty workspace: never raw-copies the leaving settings rows', async () => {
    const store = useWorkspaceStore();

    const created = await store.create(' Projects ', {
      copySettings: true,
      emoji: '📁',
      color: '#fff',
    });

    expect(created.id).toBe('ws-new');
    expect(h.create).toHaveBeenCalledWith(' Projects ', {
      emoji: '📁',
      color: '#fff',
      copySettings: false,
    });
    expect(store.workspaces).toEqual([
      expect.objectContaining({ id: 'ws-new', name: 'Projects', emoji: '📁', orgId: 'org-1' }),
    ]);
  });

  it('gates settings through creation and reloads the active workspace after', async () => {
    const calls = [];
    h.begin.mockImplementation(async () => {
      calls.push('begin');
    });
    h.end.mockImplementation(async () => {
      calls.push('end');
    });
    h.create.mockImplementation(async () => {
      calls.push('create');
      return { id: 'ws-new', name: 'Projects', role: 'owner' };
    });
    const store = useWorkspaceStore();

    await store.create('Projects');

    expect(calls).toEqual(['begin', 'create', 'end']);
  });
});
