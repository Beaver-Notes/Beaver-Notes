import emitter from 'tiny-emitter/instance';

import { isMacOSRuntime } from '@/lib/tauri/runtime';
import { getTranslations } from '@/utils/i18n/getTranslations';

function getModifierKey() {
  return isMacOSRuntime() ? 'Cmd' : 'Ctrl';
}

// Titles are read from the settings-backed locale at access time, so the
// palette follows a language change without a reload.
let commands = [
  {
    id: 'new-note',
    get title() {
      return getTranslations().commands.newNote;
    },
    icon: 'riEditLine',
    shortcut: [getModifierKey(), 'N'],
    handler: () => emitter.emit('new-note'),
  },
  {
    id: 'new-folder',
    get title() {
      return getTranslations().commands.newFolder;
    },
    icon: 'riFolder5Fill',
    shortcut: [getModifierKey(), 'N'],
    handler: () => emitter.emit('new-folder'),
  },
  {
    id: 'settings',
    get title() {
      return getTranslations().commands.settings;
    },
    icon: 'riSettingsLine',
    shortcut: [getModifierKey(), ','],
    handler: () => emitter.emit('open-settings'),
  },
  {
    id: 'dark-theme',
    icon: 'riMoonClearLine',
    get title() {
      return getTranslations().commands.darkTheme;
    },
    handler: () => emitter.emit('dark'),
  },
  {
    id: 'light-theme',
    icon: 'riSunLine',
    get title() {
      return getTranslations().commands.lightTheme;
    },
    handler: () => emitter.emit('light'),
  },
];

export default commands;
