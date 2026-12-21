import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => {
  const registry = {
    items: [
      { id: 'bold', defaultVisible: true },
      { id: 'italic', defaultVisible: true },
      { id: 'underline', defaultVisible: false },
    ],
    all() {
      return [...this.items];
    },
    has(id) {
      return this.items.some((item) => item.id === id);
    },
    get(id) {
      return this.items.find((item) => item.id === id) ?? null;
    },
  };
  return {
    registry,
    readSettingRow: vi.fn(),
    writeSettingRow: vi.fn(),
  };
});

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));
vi.mock('@/lib/native/app', () => ({
  setMenuVisibility: vi.fn(async () => {}),
  setZoomLevel: vi.fn(async () => {}),
}));
vi.mock('@/lib/tauri-bridge', () => ({
  backend: { isPhoneRuntime: () => false },
}));
vi.mock('@/utils/ui/toolbarRegistry.js', () => ({
  toolbarRegistry: mocks.registry,
}));

import { useSettingsStore } from '@/store/settings';
import { useToolbarConfig } from '../useToolbarConfig';

async function microtasks() {
  // Enough microtask turns for the shared mutation queue and the store's
  // write queue to advance one step without advancing any timers.
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

beforeEach(async () => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  mocks.writeSettingRow.mockResolvedValue(undefined);
  mocks.readSettingRow.mockImplementation(async (key) => {
    if (key === 'toolbarConfig') {
      return {
        found: true,
        value: JSON.stringify([
          { id: 'italic', visible: true },
          { id: 'bold', visible: false },
        ]),
      };
    }
    return { found: false, value: undefined };
  });
  await useSettingsStore().load();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useToolbarConfig is store-backed', () => {
  it('reads the merged toolbar config from store values', () => {
    const toolbar = useToolbarConfig();
    expect(toolbar.config.value).toEqual([
      { id: 'italic', visible: true },
      { id: 'bold', visible: false },
      { id: 'underline', visible: true },
    ]);
  });

  it('writes toggles immediately without a debounce timer and shares store state', async () => {
    vi.useFakeTimers();
    const first = useToolbarConfig();
    const second = useToolbarConfig();
    const store = useSettingsStore();

    const pending = first.toggleItem('bold');
    await microtasks();

    // No timer advanced: the write is already queued through the settings store.
    expect(mocks.writeSettingRow).toHaveBeenCalledTimes(1);
    expect(mocks.writeSettingRow).toHaveBeenCalledWith(
      'toolbarConfig',
      expect.arrayContaining([{ id: 'bold', visible: true }])
    );
    await pending;

    expect(store.values.toolbarConfig).toEqual(
      expect.arrayContaining([{ id: 'bold', visible: true }])
    );
    expect(
      second.config.value.find((item) => item.id === 'bold')?.visible
    ).toBe(true);
    expect(first.visibleCount.value).toBe(3);
  });

  it('serializes overlapping toggle and reorder mutations from separate callers without losing updates', async () => {
    const first = useToolbarConfig();
    const second = useToolbarConfig();
    const store = useSettingsStore();
    const writes = [];
    mocks.writeSettingRow.mockImplementation(
      (key, value) =>
        new Promise((resolve) => {
          writes.push({ key, value, resolve });
        })
    );

    // Initial stored config: italic visible, bold hidden, underline added visible.
    const toggleBold = first.toggleItem('bold');
    const toggleItalic = second.toggleItem('italic');
    const moveItalicAfterBold = first.reorder(0, 1);
    await microtasks();

    // Only the first write is in flight; the later mutations must build their
    // payloads from the state left by the previous settled write.
    expect(writes).toHaveLength(1);
    expect(writes[0].value).toEqual([
      { id: 'italic', visible: true },
      { id: 'bold', visible: true },
      { id: 'underline', visible: true },
    ]);

    writes[0].resolve();
    await microtasks();
    await microtasks();
    expect(writes).toHaveLength(2);
    expect(writes[1].value).toEqual([
      { id: 'italic', visible: false },
      { id: 'bold', visible: true },
      { id: 'underline', visible: true },
    ]);

    writes[1].resolve();
    await microtasks();
    await microtasks();
    expect(writes).toHaveLength(3);
    expect(writes[2].value).toEqual([
      { id: 'bold', visible: true },
      { id: 'italic', visible: false },
      { id: 'underline', visible: true },
    ]);

    writes[2].resolve();
    await Promise.all([toggleBold, toggleItalic, moveItalicAfterBold]);

    expect(store.values.toolbarConfig).toEqual([
      { id: 'bold', visible: true },
      { id: 'italic', visible: false },
      { id: 'underline', visible: true },
    ]);
    expect(first.config.value).toEqual(store.values.toolbarConfig);
    expect(second.config.value).toEqual(store.values.toolbarConfig);
  });

  it('reorders and resets through the store without timers', async () => {
    vi.useFakeTimers();
    const toolbar = useToolbarConfig();
    const store = useSettingsStore();

    const reordered = toolbar.reorder(0, 1);
    await microtasks();
    expect(mocks.writeSettingRow).toHaveBeenCalledTimes(1);
    await reordered;
    expect((store.values.toolbarConfig).map((item) => item.id)).toEqual([
      'bold',
      'italic',
      'underline',
    ]);

    const reset = toolbar.reset();
    await microtasks();
    expect(mocks.writeSettingRow).toHaveBeenCalledTimes(2);
    await reset;
    expect(store.values.toolbarConfig).toEqual([
      { id: 'bold', visible: true },
      { id: 'italic', visible: true },
      { id: 'underline', visible: false },
    ]);
  });
});
