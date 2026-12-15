import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-caret';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { createDedupedRemoteAwareness } from '@/composable/usePresence';

const editors = [];

afterEach(() => {
  while (editors.length) {
    const editor = editors.pop();
    if (!editor.isDestroyed) editor.destroy();
  }
  document.body.innerHTML = '';
});

function makeEditor(doc, awareness, name) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: [
      Document,
      Paragraph,
      Text,
      Collaboration.configure({ document: doc, field: 'content' }),
      CollaborationCursor.configure({
        provider: { awareness },
        user: { id: 'u-' + name, name, color: '#ff0000' },
      }),
    ],
  });
  editors.push(editor);
  return editor;
}

function seedDuplicateRemoteStates(wrapAwareness) {
  const local = new Y.Doc();
  const peerA = new Y.Doc();
  const peerB = new Y.Doc();
  const awareness = new Awareness(local);
  const remoteA = new Awareness(peerA);
  const remoteB = new Awareness(peerB);

  const editor = makeEditor(local, wrapAwareness ? wrapAwareness(awareness) : awareness, 'local');
  editor.commands.setContent('<p>hello world</p>');

  Y.applyUpdate(peerA, Y.encodeStateAsUpdate(local));
  Y.applyUpdate(peerB, Y.encodeStateAsUpdate(local));
  const textA = peerA.getXmlFragment('content').get(0).get(0);
  const textB = peerB.getXmlFragment('content').get(0).get(0);

  for (const [remote, text, index] of [[remoteA, textA, 1], [remoteB, textB, 7]]) {
    remote.setLocalState({
      user: { id: 'teamb-id', name: 'teamb', color: '#00ff00' },
      cursor: {
        anchor: Y.createRelativePositionFromTypeIndex(text, index),
        head: Y.createRelativePositionFromTypeIndex(text, index + 4),
      },
    });
    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remote, [remote.clientID]), 'test');
  }
  return awareness;
}

function labelTexts() {
  return [...document.querySelectorAll('.collaboration-carets__label')].map((el) => el.textContent);
}

describe('collaboration caret dedupe', () => {
  it('shows every raw awareness client, including duplicate account sessions', async () => {
    seedDuplicateRemoteStates();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(labelTexts()).toEqual(['teamb', 'teamb']);
  });

  it('dedupes remote awareness states by account id', () => {
    const raw = seedDuplicateRemoteStates();
    const deduped = createDedupedRemoteAwareness(raw, 'local-id');
    const states = [...deduped.getStates().values()];
    expect(states.filter((state) => state?.user?.id === 'teamb-id')).toHaveLength(1);
    // Local awareness state stays present; yCursorPlugin filters it by client ID.
    expect(states.some((state) => state?.user?.id === 'u-local')).toBe(true);
  });

  it('renders one caret label when one account has two awareness sessions', async () => {
    seedDuplicateRemoteStates((raw) => createDedupedRemoteAwareness(raw, 'local-id'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(labelTexts()).toEqual(['teamb']);
  });
});
