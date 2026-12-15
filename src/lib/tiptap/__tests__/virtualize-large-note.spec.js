import { describe, expect, it } from 'vitest';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { virtualizeTopLevelFor } from '@/lib/tiptap/virtualize';

// C-47 (`audit/LARGE-NOTE-RENDER.md`): the note's whole weight is one paragraph
// far below the fold. `virtualizeTopLevelFor` turns the fork's node-count
// threshold off for a document that big, and the fork then keeps that block out
// of the DOM until the reader scrolls to it — which is what makes the open cheap.

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block', toDOM: () => ['p', 0] },
    text: { group: 'inline' },
  },
});

const HUGE = 'x'.repeat(400_000);

function makeDoc(texts) {
  return schema.nodes.doc.create(
    null,
    texts.map((text) => schema.nodes.paragraph.create(null, text ? schema.text(text) : null))
  );
}

// happy-dom has no layout, so the viewport and the scroll container need one.
function withLayout(height, callback) {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (this === document.body || this === document.documentElement) {
      return { top: 0, bottom: height, left: 0, right: 800, width: 800, height };
    }
    return originalRect.call(this);
  };
  try {
    return callback();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    if (descriptor) Object.defineProperty(window, 'innerHeight', descriptor);
    else delete window.innerHeight;
  }
}

function mount(texts, virtualizeTopLevel) {
  const place = document.createElement('div');
  document.body.appendChild(place);
  const view = new EditorView(place, {
    state: EditorState.create({ doc: makeDoc(texts) }),
    virtualizeTopLevel,
  });
  return {
    view,
    placeholders: () => view.dom.querySelectorAll('.ProseMirror-virtual-placeholder').length,
    unmount() {
      view.destroy();
      place.remove();
    },
  };
}

describe('a large note under the fork’s virtualization', () => {
  it('leaves the oversized paragraph out of the DOM', () => {
    // 40 small blocks push the huge one well past the viewport and its
    // overscan, which is where the note in the audit has it.
    const texts = ['intro', 'second', 'third', ...Array(40).fill('filler'), HUGE, 'tail'];

    withLayout(200, () => {
      const note = mount(texts, virtualizeTopLevelFor({ modelValue: HUGE }));

      expect(note.placeholders()).toBeGreaterThan(0);
      expect(note.view.dom.textContent).not.toContain(HUGE);

      note.unmount();
    });
  });

  it('keeps rendering a small note whole', () => {
    const texts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

    withLayout(200, () => {
      const note = mount(texts, virtualizeTopLevelFor({ modelValue: 'a small note' }));

      // The threshold a normal note has always had, so the fork stays idle.
      expect(note.placeholders()).toBe(0);
      expect(note.view.dom.textContent).toBe(texts.join(''));

      note.unmount();
    });
  });
});
