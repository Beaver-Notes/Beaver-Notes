import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => {
  const backend = {
    isPhoneRuntime: vi.fn(() => false),
    isMobileRuntime: vi.fn(() => false),
    isIPadRuntime: vi.fn(() => false),
    isFoldablePhoneRuntime: vi.fn(() => false),
    isTabletRuntime: vi.fn(() => false),
    isIOSRuntime: vi.fn(() => false),
    isMacOSRuntime: vi.fn(() => false),
    isDesktopRuntime: vi.fn(() => true),
    listen: vi.fn(async () => () => {}),
    listenPayload: vi.fn(async () => () => {}),
    emit: vi.fn(async () => {}),
    invoke: vi.fn(async () => undefined),
  };
  return {
    readSettingRow: vi.fn(),
    writeSettingRow: vi.fn(),
    getSystemFonts: vi.fn(async () => []),
    setMenuVisibility: vi.fn(async () => {}),
    setZoomLevel: vi.fn(async () => {}),
    getNativeDarkTheme: vi.fn(async () => false),
    emit: vi.fn(async () => {}),
    listen: vi.fn(async () => () => {}),
    backend,
  };
});

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));

vi.mock('@/lib/native/app', () => ({
  getSystemFonts: mocks.getSystemFonts,
  setMenuVisibility: mocks.setMenuVisibility,
  setZoomLevel: mocks.setZoomLevel,
  getNativeDarkTheme: mocks.getNativeDarkTheme,
}));

vi.mock('@/lib/tauri-bridge', () => ({ backend: mocks.backend }));

vi.mock('@/lib/tauri/runtime', () => ({
  isPhoneRuntime: () => mocks.backend.isPhoneRuntime(),
  isMobileRuntime: () => mocks.backend.isMobileRuntime(),
  isMacOSRuntime: () => mocks.backend.isMacOSRuntime(),
  isIOSRuntime: () => mocks.backend.isIOSRuntime(),
  isIPadRuntime: () => mocks.backend.isIPadRuntime(),
  isFoldablePhoneRuntime: () => mocks.backend.isFoldablePhoneRuntime(),
  isTabletRuntime: () => mocks.backend.isTabletRuntime(),
  isDesktopRuntime: () => mocks.backend.isDesktopRuntime(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  emit: mocks.emit,
  listen: mocks.listen,
}));

vi.mock('@/lib/dayjs', () => ({
  default: { locale: vi.fn(), extend: vi.fn() },
}));

vi.mock('@/lib/native/app-icon', () => ({
  isSupported: vi.fn(async () => ({ value: false })),
  getName: vi.fn(async () => ({ value: null })),
  changeIcon: vi.fn(async () => {}),
  resetIcon: vi.fn(async () => {}),
}));

import Appearance from '@/pages/settings/Appearance.vue';
import Switch from '@/components/ui/Switch.vue';
import { useSettingsStore } from '@/store/settings';
import { installRuntimeSettingsEffects } from '@/lib/settings-runtime';

function mockStored(entries) {
  mocks.readSettingRow.mockImplementation(async (key) => {
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      return { found: true, value: entries[key] };
    }
    return { found: false, value: undefined };
  });
}

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

async function mountAppearance(stored = {}) {
  mockStored({
    theme: 'light',
    selectedDarkText: 'white',
    visibilityMenubar: false,
    reducedMotion: false,
    highContrast: false,
    zoomLevel: 1.2,
    ...stored,
  });
  const settings = useSettingsStore();
  await settings.load();
  const wrapper = mount(Appearance, {
    global: {
      components: {
        UiSwitch: Switch,
        VRemixicon: { template: '<i />' },
        UiSelect: {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template:
            '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value="Inter">Inter</option></select>',
        },
      },
    },
  });
  await settle();
  return { wrapper, settings };
}

function zoomButtons(wrapper) {
  return wrapper
    .findAll('button[aria-pressed]')
    .filter((button) => button.text().trim() === 'A');
}

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('style');
  mocks.writeSettingRow.mockResolvedValue(undefined);
  mocks.setMenuVisibility.mockResolvedValue(undefined);
  mocks.setZoomLevel.mockResolvedValue(undefined);
  mocks.backend.isPhoneRuntime.mockReturnValue(false);
  mocks.backend.isMobileRuntime.mockReturnValue(false);
  mocks.backend.isDesktopRuntime.mockReturnValue(true);
  mocks.backend.isIOSRuntime.mockReturnValue(false);
  mocks.backend.isMacOSRuntime.mockReturnValue(false);
  installRuntimeSettingsEffects();
});

afterEach(() => {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('style');
});

describe('Appearance store-backed settings', () => {
  it('marks only the matching zoom preset pressed for stored 1.20', async () => {
    const { wrapper } = await mountAppearance({ zoomLevel: 1.2 });

    const buttons = zoomButtons(wrapper);
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => b.attributes('aria-pressed'))).toEqual([
      'false',
      'false',
      'false',
      'true',
    ]);
    // The selected preset is the Large card.
    expect(buttons[3].element.parentElement?.textContent).toContain('Large');
    expect(document.body.style.zoom || '').toBe('');
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
  });

  it('saves a numeric zoom preset through the store and applies it once', async () => {
    const { wrapper, settings } = await mountAppearance({ zoomLevel: 1.2 });

    await zoomButtons(wrapper)[1].trigger('click');
    await settle();

    expect(mocks.writeSettingRow).toHaveBeenCalledWith('zoomLevel', 1.0);
    expect(settings.values.zoomLevel).toBe(1.0);
    expect(mocks.setZoomLevel).toHaveBeenCalledTimes(1);
    expect(mocks.setZoomLevel).toHaveBeenCalledWith(1.0);
    expect(
      zoomButtons(wrapper).map((b) => b.attributes('aria-pressed'))
    ).toEqual(['false', 'true', 'false', 'false']);
  });

  it('maps the dark-text switch to #CCCCCC and white', async () => {
    const { wrapper, settings } = await mountAppearance();

    const input = wrapper.get('#appearance-clear-font');
    await input.setValue(true);
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenLastCalledWith(
      'selectedDarkText',
      '#CCCCCC'
    );
    expect(settings.values.selectedDarkText).toBe('#CCCCCC');
    expect(
      document.documentElement.style.getPropertyValue('--selected-dark-text')
    ).toBe('#CCCCCC');

    await input.setValue(false);
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenLastCalledWith(
      'selectedDarkText',
      'white'
    );
    expect(settings.values.selectedDarkText).toBe('white');
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
  });

  it('maps the menu bar switch to the stored hidden flag', async () => {
    const { wrapper, settings } = await mountAppearance({
      visibilityMenubar: false,
    });

    const input = wrapper.get('#appearance-menubar');
    expect(input.element.checked).toBe(true);
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();

    await input.setValue(false);
    await settle();

    expect(mocks.writeSettingRow).toHaveBeenLastCalledWith(
      'visibilityMenubar',
      true
    );
    expect(settings.values.menubarHidden).toBe(true);
    expect(mocks.setMenuVisibility).toHaveBeenCalledTimes(1);
    expect(mocks.setMenuVisibility).toHaveBeenCalledWith(false);

    await input.setValue(true);
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenLastCalledWith(
      'visibilityMenubar',
      false
    );
    expect(settings.values.menubarHidden).toBe(false);
    expect(mocks.setMenuVisibility).toHaveBeenLastCalledWith(true);
  });

  it('applies reduced motion and high contrast through the store', async () => {
    const { wrapper, settings } = await mountAppearance();

    await wrapper.get('#appearance-reduced-motion').setValue(true);
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('reducedMotion', true);
    expect(settings.values.reducedMotion).toBe(true);
    expect(
      document.documentElement.classList.contains('prefers-reduced-motion')
    ).toBe(true);

    await wrapper.get('#appearance-high-contrast').setValue(true);
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('highContrast', true);
    expect(settings.values.highContrast).toBe(true);
    expect(
      document.documentElement.classList.contains('high-contrast')
    ).toBe(true);
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
  });

  it('persists theme, accent and fonts through the store without native menu/zoom calls', async () => {
    const { wrapper, settings } = await mountAppearance();

    const radios = wrapper.findAll('input[type="radio"]');
    await radios[1].setValue();
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('theme', 'dark');
    expect(settings.values.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    await wrapper.get('button[aria-label="Blue"]').trigger('click');
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('colorScheme', 'blue');
    expect(settings.values.accentColor).toBe('blue');
    expect(document.documentElement.classList.contains('blue')).toBe(true);
    expect(document.documentElement.classList.contains('amber')).toBe(false);

    wrapper.vm.updateFont('Inter');
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('selectedFont', 'Inter');
    expect(settings.values.selectedFont).toBe('Inter');
    expect(
      document.documentElement.style.getPropertyValue('--selected-font')
    ).toBe('Inter');

    wrapper.vm.updateCodeFont('Hack');
    await settle();
    expect(mocks.writeSettingRow).toHaveBeenCalledWith(
      'selectedCodeFont',
      'Hack'
    );
    expect(settings.values.selectedCodeFont).toBe('Hack');
    expect(
      document.documentElement.style.getPropertyValue('--selected-font-code')
    ).toBe('Hack');

    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('disables a toggle while its write is pending and surfaces failures', async () => {
    let rejectWrite;
    mocks.writeSettingRow.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectWrite = reject;
        })
    );
    const { wrapper, settings } = await mountAppearance();

    const input = wrapper.get('#appearance-menubar');
    await input.setValue(false);
    await nextTick();
    expect(input.element.disabled).toBe(true);

    rejectWrite(new Error('storage write failed'));
    await settle();

    expect(input.element.disabled).toBe(false);
    expect(settings.values.menubarHidden).toBe(false);
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    const alert = wrapper.get('[role="alert"]');
    expect(alert.text()).toContain('storage write failed');
  });

  it('surfaces a failed settings load with a retry that loads stored values again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.readSettingRow.mockRejectedValue(new Error('storage offline'));
    const settings = useSettingsStore();
    await settings.load();
    const wrapper = mount(Appearance, {
      global: {
        components: {
          UiSwitch: Switch,
          VRemixicon: { template: '<i />' },
          UiSelect: {
            props: ['modelValue'],
            emits: ['update:modelValue'],
            template:
              '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value="Inter">Inter</option></select>',
          },
        },
      },
    });
    await settle();

    expect(settings.loadFailed).toBe(true);
    expect(wrapper.get('[role="alert"]').text()).toContain('storage offline');
    expect(warn).toHaveBeenCalledWith(
      '[settings] load failed:',
      'storage offline'
    );
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'Retry');
    expect(retry).toBeTruthy();

    mockStored({
      theme: 'dark',
      selectedDarkText: 'white',
      visibilityMenubar: false,
      reducedMotion: false,
      highContrast: false,
      zoomLevel: 1.2,
    });
    await retry.trigger('click');
    await settle();

    expect(settings.loadFailed).toBe(false);
    expect(settings.lastError).toBeNull();
    expect(settings.values.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(mocks.writeSettingRow).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('keeps the failed-load alert and Retry after a clean setting write until retry succeeds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.readSettingRow.mockRejectedValue(new Error('storage offline'));
    const settings = useSettingsStore();
    await settings.load();
    const wrapper = mount(Appearance, {
      global: {
        components: {
          UiSwitch: Switch,
          VRemixicon: { template: '<i />' },
          UiSelect: {
            props: ['modelValue'],
            emits: ['update:modelValue'],
            template:
              '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value="Inter">Inter</option></select>',
          },
        },
      },
    });
    await settle();

    const radios = wrapper.findAll('input[type="radio"]');
    await radios[1].setValue();
    await settle();
    await wrapper.get('button[aria-label="Blue"]').trigger('click');
    await settle();

    expect(settings.values.theme).toBe('dark');
    expect(settings.values.accentColor).toBe('blue');
    expect(settings.loadFailed).toBe(true);
    expect(settings.lastError).toBe('storage offline');
    expect(wrapper.get('[role="alert"]').text()).toContain('storage offline');
    expect(settings.loadError).toBe('storage offline');
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'Retry');
    expect(retry).toBeTruthy();

    mockStored({
      theme: 'dark',
      selectedDarkText: 'white',
      visibilityMenubar: false,
      reducedMotion: false,
      highContrast: false,
      zoomLevel: 1.2,
    });
    await retry.trigger('click');
    await settle();

    expect(settings.loadFailed).toBe(false);
    expect(settings.loadError).toBeNull();
    expect(settings.lastError).toBeNull();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(settings.values.theme).toBe('dark');
    warn.mockRestore();
  });
});
