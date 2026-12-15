import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ mirror: 'dark', writes: [] }));

vi.mock('@/lib/settings', () => ({
  getSettingSync: (key) => (key === 'theme' ? state.mirror : undefined),
  setSetting: (key, value) => {
    state.writes.push([key, value]);
    return Promise.resolve();
  },
}));
vi.mock('@/lib/native/app', () => ({ getNativeDarkTheme: () => Promise.resolve(false) }));
vi.mock('@/lib/tauri/runtime', () => ({ isMobileRuntime: () => false }));

import { useTheme } from '../theme';

// The boot path runs before the settings store is hydrated, so it only sees the
// mirror: persisting that read wrote the default over the user's choice and the
// choice was lost on every launch (C-60).
describe('the boot read never writes the theme back', () => {
  beforeEach(() => {
    state.writes = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('applies the mirrored theme without persisting it', () => {
    state.mirror = 'dark';
    const theme = useTheme();
    theme.loadTheme();

    expect(theme.currentTheme.value).toBe('dark');
    expect(state.writes).toEqual([]);
  });

  it('persists a user choice', () => {
    const theme = useTheme();
    theme.setTheme('dark');

    expect(theme.currentTheme.value).toBe('dark');
    expect(state.writes).toEqual([['theme', 'dark']]);
  });
});
