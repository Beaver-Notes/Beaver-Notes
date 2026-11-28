import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import Footnote from '../footnote';
import Footnotes from '../footnotes';
import FootnoteReference from '../reference';

const content = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Intro ' },
        {
          type: 'footnoteReference',
          attrs: { 'data-id': 'fn1', referenceNumber: '1' },
        },
      ],
    },
    {
      type: 'footnotes',
      content: [
        {
          type: 'footnote',
          attrs: { 'data-id': 'fn1', id: 'fn:1' },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Footnote text' }] },
          ],
        },
      ],
    },
  ],
};

const emptyRect = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('focusFootnote', () => {
  it('scrolls the footnote position into view when its list item has no layout box', () => {
    // A virtualized footnotes block has no rendered <li> box; only its
    // top-level block owns one. Drive the real scroll glide with manual frames.
    const frames = [];
    let now = 0;
    vi.stubGlobal('requestAnimationFrame', (cb) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      writable: true,
      value: 0,
    });
    vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => {
      window.scrollY = Math.max(0, y);
    });
    vi.spyOn(window, 'matchMedia').mockImplementation(() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));

    const editor = new Editor({
      content,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });

    let footnotePos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'footnote' && node.attrs['data-id'] === 'fn1') {
        footnotePos = pos;
        return false;
      }
    });
    expect(footnotePos).toBeGreaterThan(0);

    const footnotesBlock = editor.view.dom.children[
      editor.state.doc.resolve(footnotePos).index(0)
    ];
    expect(footnotesBlock.tagName).toBe('OL');

    const rects = new Map([
      [footnotesBlock, { ...emptyRect, top: 5000, height: 400, bottom: 5400 }],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        return rects.get(this) || emptyRect;
      }
    );

    editor.commands.focusFootnote('fn1');
    for (let i = 0; i < 40 && frames.length; i += 1) {
      const frame = frames.shift();
      now += 16;
      frame(now);
    }

    // Selection still lands at the end of the footnote's text.
    let footnoteNode;
    editor.state.doc.descendants((node, pos) => {
      if (pos === footnotePos) footnoteNode = node;
    });
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(editor.state.selection.$from.parentOffset).toBe(
      footnoteNode.textContent.length
    );
    // The footnote's top-level block (top 5000) is centered in an 800px
    // viewport, so the document must scroll near 4600 — not stay at the top.
    expect(window.scrollY).toBeGreaterThan(4000);

    editor.destroy();
  });
});
