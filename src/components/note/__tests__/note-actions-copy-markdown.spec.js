import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const { copyToClipboard, tiptapToMarkdown } = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  tiptapToMarkdown: vi.fn(() => '# Title\n\n**bold**'),
}));

vi.mock('@/composable/useNoteMenu', () => ({
  useNoteMenu: () => ({
    store: { inReaderMode: false },
    translations: { menu: { share: '', readerMode: '' } },
    shareActions: [],
    toggleReaderMode: vi.fn(),
    deleteNode: vi.fn(),
    lockNote: vi.fn(),
    toggleBookmark: vi.fn(),
    toggleArchive: vi.fn(),
    toggleFullWidth: vi.fn(),
    copyNoteContent: vi.fn(),
  }),
}));
vi.mock('@/store/note', () => ({
  useNoteStore: () => ({ update: vi.fn(), lockNote: vi.fn() }),
}));
vi.mock('@/store/account', () => ({
  useAccountStore: () => ({ isAuthenticated: false }),
}));
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({
    translations: { value: { card: {}, dialog: {}, settings: {} } },
  }),
}));
vi.mock('@/composable/clipboard', () => ({
  useClipboard: () => ({ copyState: 0, copyToClipboard }),
}));
vi.mock('@/utils/crypto/encryption.js', () => ({ verifyPassphrase: vi.fn() }));
vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ prompt: vi.fn(), alert: vi.fn() }),
}));
vi.mock('@/utils/markdown.js', () => ({ tiptapToMarkdown }));

import NoteActions from '../NoteActions.vue';

const editorJson = { type: 'doc', content: [] };
const baseProps = {
  editor: {
    chain: () => ({
      focus: () => ({
        undo: () => ({ run: vi.fn() }),
        redo: () => ({ run: vi.fn() }),
      }),
    }),
    getText: () => 'Title bold',
    getJSON: () => editorJson,
  },
  id: 'n1',
  note: { id: 'n1', isBookmarked: false, isArchived: false, isFullWidth: false },
  goBack: vi.fn(),
};

function mountActions() {
  return mount(NoteActions, {
    props: baseProps,
    global: {
      directives: { tooltip: {} },
      stubs: [
        'ui-popover',
        'ui-list',
        'ui-list-item',
        'ui-switch',
        'ui-modal',
        'presence-avatars',
        'share-modal',
        'history-panel',
        'v-remixicon',
      ],
    },
  });
}

describe('NoteActions copy Markdown source', () => {
  beforeEach(() => {
    copyToClipboard.mockReset();
    tiptapToMarkdown.mockReset();
    tiptapToMarkdown.mockReturnValue('# Title\n\n**bold**');
  });

  it('copies the Markdown serialization of the live editor', () => {
    const wrapper = mountActions();

    wrapper.vm.copyMarkdownSource();

    expect(tiptapToMarkdown).toHaveBeenCalledWith(editorJson, { noteId: 'n1' });
    expect(copyToClipboard).toHaveBeenCalledWith('# Title\n\n**bold**');
  });
});
