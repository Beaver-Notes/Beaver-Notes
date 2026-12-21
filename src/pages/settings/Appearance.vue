<template>
  <div class="general mb-14 w-full max-w-xl space-y-6">
    <p
      v-if="settingsError"
      role="alert"
      class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
    >
      <span>{{ settingsError }}</span>
      <button
        v-if="canRetrySettings"
        type="button"
        :disabled="retryingSettings"
        class="rounded-lg border border-current px-3 py-1 text-xs font-medium disabled:opacity-60"
        @click="retrySettings"
      >
        {{
          retryingSettings
            ? translations.settings?.retrying || 'Retrying…'
            : translations.settings?.retry || 'Retry'
        }}
      </button>
    </p>
    <!-- Theme picker -->
    <div class="space-y-3">
      <h3 class="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
        {{ translations.appearance.appTheme || 'Theme' }}
      </h3>
      <div class="grid grid-cols-3 gap-3 sm:gap-4">
        <label class="cursor-pointer min-w-0 select-none">
          <input
            type="radio"
            name="theme"
            value="light"
            class="peer sr-only"
            :checked="state.theme === 'light'"
            :disabled="isPending('theme')"
            @change="setTheme('light')"
          />
          <div
            class="relative w-full h-[84px] sm:h-[96px] rounded-2xl border-2 overflow-hidden bg-[#f4f4f6] transition-colors"
            :class="
              state.theme === 'light'
                ? 'ring-2 ring-primary'
                : 'border-neutral-200 dark:border-neutral-700'
            "
          >
            <div
              class="absolute bottom-0 left-[14px] sm:left-[16px] right-0 h-[56px] sm:h-[64px] bg-white rounded-tl-2xl pt-2 sm:pt-2.5 pl-3 sm:pl-3.5 flex items-start"
            >
              <span
                class="text-xl sm:text-2xl font-extrabold text-black tracking-tight"
                >Aa</span
              >
            </div>
          </div>
          <span
            class="mt-1.5 block text-xs sm:text-sm font-medium text-center"
            :class="
              state.theme === 'light'
                ? 'text-primary'
                : 'text-neutral-600 dark:text-neutral-400'
            "
            >{{ translations.appearance.light || 'Light' }}</span
          >
        </label>

        <label class="cursor-pointer min-w-0 select-none">
          <input
            type="radio"
            name="theme"
            value="dark"
            class="peer sr-only"
            :checked="state.theme === 'dark'"
            :disabled="isPending('theme')"
            @change="setTheme('dark')"
          />
          <div
            class="relative w-full h-[84px] sm:h-[96px] rounded-2xl border-2 overflow-hidden bg-[#3c3c3c] transition-colors"
            :class="
              state.theme === 'dark'
                ? 'ring-2 ring-primary'
                : 'border-neutral-200 dark:border-neutral-700'
            "
          >
            <div
              class="absolute bottom-0 left-[14px] sm:left-[16px] right-0 h-[56px] sm:h-[64px] bg-[#121212] rounded-tl-2xl pt-2 sm:pt-2.5 pl-3 sm:pl-3.5 flex items-start"
            >
              <span
                class="text-xl sm:text-2xl font-extrabold text-white tracking-tight"
                >Aa</span
              >
            </div>
          </div>
          <span
            class="mt-1.5 block text-xs sm:text-sm font-medium text-center"
            :class="
              state.theme === 'dark'
                ? 'text-primary'
                : 'text-neutral-600 dark:text-neutral-400'
            "
            >{{ translations.appearance.dark || 'Dark' }}</span
          >
        </label>

        <label class="cursor-pointer min-w-0 select-none">
          <input
            type="radio"
            name="theme"
            value="system"
            class="peer sr-only"
            :checked="state.theme === 'system'"
            :disabled="isPending('theme')"
            @change="setTheme('system')"
          />
          <div
            class="relative w-full h-[84px] sm:h-[96px] rounded-2xl border-2 overflow-hidden flex transition-colors"
            :class="
              state.theme === 'system'
                ? 'ring-2 ring-primary'
                : 'border-neutral-200 dark:border-neutral-700'
            "
          >
            <div class="w-1/2 h-full bg-[#3c3c3c]"></div>
            <div class="w-1/2 h-full bg-[#f4f4f6]"></div>
            <div
              class="absolute bottom-0 left-[14px] sm:left-[16px] right-1/2 h-[56px] sm:h-[64px] bg-[#121212] rounded-tl-2xl pt-2 sm:pt-2.5 pl-3 sm:pl-3.5"
            >
              <span
                class="text-xl sm:text-2xl font-extrabold text-white tracking-tight"
                >Aa</span
              >
            </div>
            <div
              class="absolute bottom-0 left-[52%] right-0 h-[56px] sm:h-[64px] bg-white rounded-tl-2xl pt-2 sm:pt-2.5 pl-3 sm:pl-3.5 flex items-start"
            >
              <span
                class="text-xl sm:text-2xl font-extrabold text-black tracking-tight"
                >Aa</span
              >
            </div>
          </div>
          <span
            class="mt-1.5 block text-xs sm:text-sm font-medium text-center"
            :class="
              state.theme === 'system'
                ? 'text-primary'
                : 'text-neutral-600 dark:text-neutral-400'
            "
            >{{ translations.appearance.system || 'System' }}</span
          >
        </label>
      </div>
    </div>

    <settings-group
      :title="translations.appearance.colorScheme || 'Accent color'"
    >
      <settings-row
        :label="translations.appearance.colorScheme || 'Accent color'"
        description="Pick the highlight used for selections and buttons."
      >
        <div class="flex flex-wrap gap-2.5">
          <button
            v-for="c in accentColors"
            :key="c.key"
            type="button"
            class="w-8 h-8 rounded-full transition focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-primary dark:focus:ring-offset-neutral-900"
            :class="c.class"
            :aria-label="c.label"
            :aria-pressed="state.accentColor === c.key"
            :title="c.label"
            :disabled="isPending('accentColor')"
            @click="setColor(c.key)"
          >
            <span
              v-if="state.accentColor === c.key"
              class="flex items-center justify-center w-full h-full"
            >
              <v-remixicon
                name="riCheckLine"
                size="16"
                class="text-white drop-shadow"
              />
            </span>
          </button>
        </div>
      </settings-row>
    </settings-group>

      <div class="grid grid-cols-4 gap-3">
        <div
          v-for="opt in [
            {
              s: 0.9,
              key: '0.9',
              label: translations.appearance.moreSpace || 'More Space',
              px: 15,
            },
            {
              s: 1.0,
              key: '1.0',
              label: translations.appearance.default || 'Default',
              px: 17,
            },
            {
              s: 1.1,
              key: '1.1',
              label: translations.appearance.medium || 'Medium',
              px: 19,
            },
            {
              s: 1.2,
              key: '1.2',
              label: translations.appearance.large || 'Large',
              px: 22,
            },
          ]"
          :key="opt.key"
          class="cursor-pointer min-w-0 select-none"
        >
          <button
            type="button"
            class="relative w-full h-[84px] sm:h-[96px] flex items-center justify-center rounded-2xl border-2 transition focus:outline-hidden"
            :class="
              isZoomSelected(opt)
                ? 'ring-primary'
                : 'border'
            "
            :aria-pressed="isZoomSelected(opt)"
            :disabled="isPending('zoomLevel')"
            @click="setZoom(opt.s)"
          >
            <span
              class="font-bold leading-none tabular-nums text-neutral-900 dark:text-white"
              :style="{ fontSize: opt.px + 'px' }"
              >A</span
            >
          </button>
          <span
            class="mt-1.5 block text-xs sm:text-sm font-medium text-center"
            :class="
              isZoomSelected(opt)
                ? 'text-primary'
                : 'text-neutral-600 dark:text-neutral-400'
            "
            >{{ opt.label }}</span
          >
        </div>
      </div>

    <settings-group :title="translations.appearance.font || 'Typography'">
      <settings-row
        control-id="appearance-font"
        :label="translations.appearance.selectFont || 'Interface font'"
        description="Font for the app shell and note list."
        stacked
        control-class="w-40 sm:w-56"
      >
        <ui-select
          id="appearance-font"
          :model-value="state.selectedFont"
          class="w-full"
          :search="true"
          @update:model-value="updateFont"
        >
          <optgroup>
            <option
              v-for="font in defaultFonts"
              :key="font.value"
              :value="font.value"
              :class="font.class"
            >
              {{ font.label }}
            </option>
          </optgroup>
          <optgroup v-if="systemFonts.length">
            <option
              v-for="fontName in systemFonts"
              :key="fontName"
              :value="fontName"
              :style="{ fontFamily: fontName }"
            >
              {{ fontName }}
            </option>
          </optgroup>
        </ui-select>
      </settings-row>

      <settings-row
        control-id="appearance-code-font"
        :label="translations.appearance.selectCodeFont || 'Code font'"
        description="Font for code blocks and inline code."
        stacked
        control-class="w-40 sm:w-56"
      >
        <ui-select
          id="appearance-code-font"
          :model-value="state.selectedCodeFont"
          class="w-full"
          @update:model-value="updateCodeFont"
        >
          <option value="Anonymous Pro" class="anonymous-pro">
            Anonymous Pro
          </option>
          <option value="Hack" class="font-hack">
            {{ tr.hack || 'Hack' }}
          </option>
          <option value="JetBrains Mono" class="font-JetBrainsMono">
            JetBrains Mono
          </option>
          <option value="Source Code Pro" class="font-source-code-pro">
            Source Code Pro
          </option>
        </ui-select>
      </settings-row>
    </settings-group>

    <settings-group
      :title="translations.appearance.interfaceOptions || 'Interface options'"
    >
      <settings-row
        control-id="appearance-clear-font"
        :label="translations.appearance.clearFont || 'Softer text in dark mode'"
        description="Use a lighter gray for text in dark mode. Easier on OLED screens."
      >
        <ui-switch
          id="appearance-clear-font"
          v-model="ClearFontChecked"
          :disabled="isPending('selectedDarkText')"
        />
      </settings-row>

      <settings-row
        control-id="appearance-reduced-motion"
        :label="translations.appearance.reducedMotion || 'Reduced motion'"
        description="Minimize animations and transitions."
      >
        <ui-switch
          id="appearance-reduced-motion"
          v-model="reducedMotion"
          :disabled="isPending('reducedMotion')"
        />
      </settings-row>

      <settings-row
        control-id="appearance-high-contrast"
        :label="translations.appearance.highContrast || 'High Contrast'"
        description="Increase contrast for text and interface borders."
      >
        <ui-switch
          id="appearance-high-contrast"
          v-model="highContrast"
          :disabled="isPending('highContrast')"
        />
      </settings-row>

      <settings-row
        v-if="isDesktopRuntime && !isMacOS"
        control-id="appearance-menubar"
        :label="translations.appearance.menuBarVisibility || 'Menu bar'"
        description="Show the application menu bar."
      >
        <ui-switch
          id="appearance-menubar"
          v-model="menubarVisible"
          :disabled="isPending('menubarHidden')"
        />
      </settings-row>
    </settings-group>

    <settings-group
      v-if="isMobileRuntime && iconsSupported"
      :title="translations.appearance.appIcon || 'App icon'"
    >
      <div class="flex flex-col">
        <button
          v-for="icon in alternateIcons"
          :key="icon.key"
          class="flex flex-row items-center gap-1 p-2 border-b last:border-b-0 transition"
          @click="
            icon.isDefault ? handleResetIcon() : handleChangeIcon(icon.name)
          "
        >
          <img
            :src="icon.img"
            :alt="icon.label"
            class="w-14 h-14 rounded-2xl shadow-sm"
          />
          <span
            class="text-xs text-neutral-500 dark:text-neutral-400 truncate w-full text-center"
          >
            {{ icon.label }}
          </span>
          <v-remixicon
             v-if="currentIconName === icon.name || (!currentIconName && icon.isDefault)"
             name="riCheckCircle"
             class="text-primary"
           />
        </button>
      </div>
    </settings-group>
  </div>
</template>

<script>
import { computed, onMounted, reactive, ref } from 'vue';
import { useTranslations } from '@/composable/useTranslations';
import { SETTINGS_SCHEMA } from '@/lib/settings-schema';
import { useSettingsStore } from '@/store/settings';
import { getSystemFonts } from '@/lib/native/app';
import { isMacOSRuntime } from '@/lib/tauri/runtime';
import { backend } from '@/lib/tauri-bridge';
import {
  isSupported,
  getName,
  changeIcon,
  resetIcon,
} from '@/lib/native/app-icon';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import SettingsRow from '@/components/settings/SettingsRow.vue';
import iosDefaultImg from '@/assets/images/app-icons/ios-default.png';
import ios1Img from '@/assets/images/app-icons/ios-1.png';
import ios2Img from '@/assets/images/app-icons/ios-2.png';
import ios3Img from '@/assets/images/app-icons/ios-3.png';
import ios4Img from '@/assets/images/app-icons/ios-4.png';
import ios5Img from '@/assets/images/app-icons/ios-5.png';
import ios6Img from '@/assets/images/app-icons/ios-6.png';
import ios7Img from '@/assets/images/app-icons/ios-7.png';
import ios8Img from '@/assets/images/app-icons/ios-8.png';
import androidDefaultImg from '@/assets/images/app-icons/android-default.webp';
import androidDevImg from '@/assets/images/app-icons/android-dev.webp';
import androidDarkImg from '@/assets/images/app-icons/android-dark.webp';
import androidFullImg from '@/assets/images/app-icons/android-full.webp';
import androidSpaceImg from '@/assets/images/app-icons/android-space.webp';
import androidDarkOutlineImg from '@/assets/images/app-icons/android-darkoutline.webp';
import androidFeltImg from '@/assets/images/app-icons/android-felt.webp';
import androidRainbowImg from '@/assets/images/app-icons/android-rainbow.webp';

const DEFAULT_UI_FONT_STACK = SETTINGS_SCHEMA.selectedFont.defaultValue;

export default {
  components: { SettingsGroup, SettingsRow },
  setup() {
    const { translations } = useTranslations();
    const tr = computed(() => translations.value?.appearanceView || {});
    function fmt(key, params) {
      const raw = tr.value[key] ?? key;
      if (!params) return raw;
      return Object.entries(params).reduce(
        (s, [k, v]) => s.replace(`{${k}}`, String(v)),
        raw,
      );
    }

    const settings = useSettingsStore();
    // The store owns the values: the controls read/write it directly, so
    // there is no second mutable snapshot that can drift from SQLite.
    const state = settings.values;
    const pending = reactive(new Set());
    const saveError = ref('');
    const settingsError = computed(
      () => saveError.value || settings.loadError || settings.lastError || '',
    );
    const canRetrySettings = computed(() => settings.loadFailed);
    const retryingSettings = ref(false);

    async function retrySettings() {
      if (retryingSettings.value) return;
      retryingSettings.value = true;
      try {
        await settings.retryLoad();
      } finally {
        retryingSettings.value = false;
      }
    }

    function isPending(key) {
      return pending.has(key);
    }

    async function persist(key, value) {
      saveError.value = '';
      pending.add(key);
      try {
        await settings.set(key, value);
      } catch (err) {
        saveError.value = err?.message || String(err);
        console.warn('[settings] write failed:', saveError.value);
      } finally {
        pending.delete(key);
      }
    }

    const isMacOS = computed(() => isMacOSRuntime());

    const ClearFontChecked = computed({
      get: () => state.selectedDarkText === '#CCCCCC',
      set: (value) => {
        void persist('selectedDarkText', value ? '#CCCCCC' : 'white');
      },
    });

    const accentColors = [
      { key: 'red', label: 'Red', class: 'bg-red-500' },
      { key: 'amber', label: 'Amber', class: 'bg-amber-400' },
      { key: 'green', label: 'Green', class: 'bg-emerald-500' },
      { key: 'blue', label: 'Blue', class: 'bg-blue-400' },
      { key: 'purple', label: 'Purple', class: 'bg-purple-400' },
      { key: 'pink', label: 'Pink', class: 'bg-pink-400' },
      { key: 'neutral', label: 'Neutral', class: 'bg-neutral-400' },
    ];

    function setColor(color) {
      return persist('accentColor', color);
    }

    function setTheme(themeName) {
      return persist('theme', themeName);
    }

    // The switch says "show the menu bar"; storage keeps the hidden meaning.
    const menubarVisible = computed({
      get: () => !state.menubarHidden,
      set: (visible) => {
        void persist('menubarHidden', !visible);
      },
    });

    const reducedMotion = computed({
      get: () => state.reducedMotion,
      set: (value) => {
        void persist('reducedMotion', value);
      },
    });

    const highContrast = computed({
      get: () => state.highContrast,
      set: (value) => {
        void persist('highContrast', value);
      },
    });

    const defaultFonts = [
      { label: 'Default', value: DEFAULT_UI_FONT_STACK, class: '' },
      { label: 'Arimo', value: 'Arimo', class: 'font-arimo' },
      { label: 'Avenir', value: 'avenir', class: 'font-avenir' },
      { label: 'EB Garamond', value: 'EB Garamond', class: 'font-eb-faramond' },
      {
        label: 'Helvetica',
        value: "'Helvetica Neue', sans-serif",
        class: 'font-helvetica',
      },
      {
        label: 'Open Dyslexic',
        value: 'OpenDyslexic',
        class: 'font-open-dyslexic',
      },
      { label: 'Roboto Mono', value: 'Roboto Mono', class: 'font-roboto-mono' },
      { label: 'Ubuntu', value: 'Ubuntu', class: 'font-ubuntu' },
    ];

    const systemFonts = ref([]);

    onMounted(async () => {
      try {
        systemFonts.value = await getSystemFonts();
      } catch (e) {
        console.error('Failed to fetch system fonts', e);
      }
    });

    function updateFont(font) {
      void persist('selectedFont', font);
    }

    function updateCodeFont(font) {
      void persist('selectedCodeFont', font);
    }

    function isZoomSelected(opt) {
      return Math.abs(Number(state.zoomLevel) - opt.s) < 0.005;
    }

    function setZoom(newZoomLevel) {
      void persist('zoomLevel', Number(newZoomLevel));
    }

    const isDesktopRuntime = backend.isDesktopRuntime();
    const isMobileRuntime = backend.isMobileRuntime();
    const isIOSRuntime = backend.isIOSRuntime();
    const iconsSupported = ref(false);
    const currentIconName = ref(null);

    const androidIcons = [
      { key: 'dev', name: 'dev', label: 'Dev', img: androidDevImg },
      { key: 'dark', name: 'dark', label: 'Dark', img: androidDarkImg },
      { key: 'full', name: 'full', label: 'Full', img: androidFullImg },
      { key: 'space', name: 'space', label: 'Space', img: androidSpaceImg },
      {
        key: 'darkoutline',
        name: 'darkoutline',
        label: 'Dark Outline',
        img: androidDarkOutlineImg,
      },
      { key: 'felt', name: 'felt', label: 'Felt', img: androidFeltImg },
      {
        key: 'rainbow',
        name: 'rainbow',
        label: 'Rainbow',
        img: androidRainbowImg,
      },
    ];

    const iosIcons = [
      { key: 'icon1', name: 'AppIcon 1', label: 'Icon 1', img: ios1Img },
      { key: 'icon2', name: 'AppIcon 2', label: 'Icon 2', img: ios2Img },
      { key: 'icon3', name: 'AppIcon 3', label: 'Icon 3', img: ios3Img },
      { key: 'icon4', name: 'AppIcon 4', label: 'Icon 4', img: ios4Img },
      { key: 'icon5', name: 'AppIcon 5', label: 'Icon 5', img: ios5Img },
      { key: 'icon6', name: 'AppIcon 6', label: 'Icon 6', img: ios6Img },
      { key: 'icon7', name: 'AppIcon 7', label: 'Icon 7', img: ios7Img },
      { key: 'icon8', name: 'AppIcon 8', label: 'Icon 8', img: ios8Img },
    ];

    const alternateIcons = computed(() => {
      const icons = isIOSRuntime ? iosIcons : androidIcons;
      return [
        {
          key: 'default',
          name: null,
          label: 'Default',
          img: isIOSRuntime ? iosDefaultImg : androidDefaultImg,
          isDefault: true,
        },
        ...icons,
      ];
    });

    async function handleChangeIcon(name) {
      try {
        const allIcons = alternateIcons.value
          .filter((i) => !i.isDefault)
          .map((i) => i.name);
        const disable = allIcons.filter((n) => n !== name);
        await changeIcon({ name, disable });
        currentIconName.value = name;
      } catch (e) {
        console.error('Failed to change icon:', e);
      }
    }

    async function handleResetIcon() {
      try {
        const allIcons = alternateIcons.value
          .filter((i) => !i.isDefault)
          .map((i) => i.name);
        await resetIcon({ disable: allIcons });
        currentIconName.value = null;
      } catch (e) {
        console.error('Failed to reset icon:', e);
      }
    }

    onMounted(async () => {
      try {
        const supported = await isSupported();
        iconsSupported.value = supported.value;
        if (supported.value) {
          const iconName = await getName();
          currentIconName.value = iconName.value;
        }
      } catch (e) {
        console.error('App icon support check failed:', e);
      }
    });

    return {
      state,
      settingsError,
      canRetrySettings,
      retryingSettings,
      retrySettings,
      isPending,
      translations,
      tr,
      fmt,
      ClearFontChecked,
      menubarVisible,
      reducedMotion,
      highContrast,
      isMacOS,
      isDesktopRuntime,
      setTheme,
      updateFont,
      updateCodeFont,
      isZoomSelected,
      setZoom,
      setColor,
      accentColors,
      defaultFonts,
      systemFonts,
      isMobileRuntime,
      iconsSupported,
      currentIconName,
      alternateIcons,
      handleChangeIcon,
      handleResetIcon,
    };
  },
};
</script>
<style scoped>
button {
  -webkit-tap-highlight-color: transparent;
}
</style>
