import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  readSettingRow: vi.fn(),
  writeSettingRow: vi.fn(),
  setZoomLevel: vi.fn(),
  setMenuVisibility: vi.fn(),
  isPhone: vi.fn(() => false),
}));

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));
vi.mock('@/lib/native/app', () => ({
  setZoomLevel: mocks.setZoomLevel,
  setMenuVisibility: mocks.setMenuVisibility,
}));
vi.mock('@/lib/tauri-bridge', () => ({
  backend: { isPhoneRuntime: mocks.isPhone },
}));
vi.mock('@/lib/tauri/runtime', () => ({
  isPhoneRuntime: mocks.isPhone,
}));

import { useSettingsStore } from '@/store/settings';
import { applyDomEffect, setSettingsEffects, applyDomEffects } from '@/lib/settings-effects';

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  document.body.removeAttribute('style');
  mocks.isPhone.mockReturnValue(false);
  mocks.writeSettingRow.mockResolvedValue(undefined);
  mocks.setZoomLevel.mockResolvedValue(undefined);
  mocks.setMenuVisibility.mockResolvedValue(undefined);
  mocks.readSettingRow.mockImplementation(async (key) => {
    if (key === 'zoomLevel') return { found: true, value: 1.2 };
    return { found: false, value: undefined };
  });
});

afterEach(() => {
  setSettingsEffects({ applyAll: applyDomEffects, apply: applyDomEffect });
  document.body.removeAttribute('style');
});

describe('zoom is store-backed', () => {
  it('loads numeric zoom without native calls and applies desktop changes once through the store', async () => {
    const store = useSettingsStore();
    await store.load();

    expect(store.values.zoomLevel).toBe(1.2);
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
    expect(document.body.style.zoom || '').toBe('');

    await store.set('zoomLevel', 1.3);
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('zoomLevel', 1.3);
    expect(mocks.setZoomLevel).toHaveBeenCalledTimes(1);
    expect(mocks.setZoomLevel).toHaveBeenCalledWith(1.3);
    expect(document.body.style.zoom || '').toBe('');
  });

  it('uses only the CSS fallback on phones', async () => {
    mocks.isPhone.mockReturnValue(true);
    const store = useSettingsStore();
    await store.load();

    expect(document.body.style.zoom).toBe('1.2');
    await store.set('zoomLevel', 1.0);
    expect(document.body.style.zoom || '').toBe('');
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
  });
});
