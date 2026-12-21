import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('@/store/app', () => ({
  useAppStore: () => ({ setting: { collapsibleHeading: false } }),
}));

import { useSettingsStore } from '@/store/settings';
import commands from '@/utils/ui/commands.js';
import { extensions } from '@/lib/tiptap';

describe('settings-backed palette and editor labels', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useSettingsStore().values.selectedLanguage = 'fr';
  });

  it('evaluates palette command titles from the current language', () => {
    const newNote = commands.find((command) => command.id === 'new-note');
    expect(newNote.title).toBe('Créer une nouvelle note');
    expect(commands.find((command) => command.id === 'settings').title).toBe(
      'Paramètres'
    );

    useSettingsStore().values.selectedLanguage = 'en';
    expect(newNote.title).toBe('Create new note');
  });

  it('evaluates the editor placeholder from the current language', () => {
    const placeholder = extensions.find(
      (extension) => extension.name === 'placeholder'
    );
    expect(placeholder).toBeTruthy();
    expect(typeof placeholder.options.placeholder).toBe('function');

    const resolve = () =>
      placeholder.options.placeholder({ editor: {}, node: {}, pos: 0 });
    expect(resolve()).toBe('Écrire quelque chose...');

    useSettingsStore().values.selectedLanguage = 'en';
    expect(resolve()).toBe('Write something… or type "/" for commands.');
  });
});
