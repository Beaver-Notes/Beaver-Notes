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

const contentWithTwoFootnotes = {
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
        { type: 'text', text: ' and ' },
        {
          type: 'footnoteReference',
          attrs: { 'data-id': 'fn2', referenceNumber: '2' },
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
            { type: 'paragraph', content: [{ type: 'text', text: 'First note' }] },
          ],
        },
        {
          type: 'footnote',
          attrs: { 'data-id': 'fn2', id: 'fn:2' },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Second note' }] },
          ],
        },
      ],
    },
  ],
};

const emptyRect = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 };

function makeScrollHarness() {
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
  return {
    drain() {
      for (let i = 0; i < 40 && frames.length; i += 1) {
        const frame = frames.shift();
        now += 16;
        frame(now);
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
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
        const rect = rects.get(this);
        if (!rect) return emptyRect;
        const top = rect.top - window.scrollY;
        return { ...rect, top, bottom: top + rect.height };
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

  it('centers the exact footnote and flashes it', () => {
    vi.useFakeTimers();
    const harness = makeScrollHarness();
    const editor = new Editor({
      content: contentWithTwoFootnotes,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });

    const footnotesBlock = editor.view.dom.querySelector('ol');
    const targetLi = footnotesBlock?.querySelector('li[data-id="fn2"]');
    expect(targetLi).not.toBeNull();

    const rects = new Map([
      [footnotesBlock, { ...emptyRect, top: 5000, height: 400, bottom: 5400 }],
      [targetLi, { ...emptyRect, top: 5300, height: 40, bottom: 5340 }],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        const rect = rects.get(this);
        if (!rect) return emptyRect;
        const top = rect.top - window.scrollY;
        return { ...rect, top, bottom: top + rect.height };
      }
    );

    editor.commands.focusFootnote('fn2');
    harness.drain();

    expect(window.scrollY).toBeGreaterThan(4800);
    expect(window.scrollY).toBeLessThan(5000);
    expect(targetLi.classList.contains('footnote-target')).toBe(true);

    vi.advanceTimersByTime(1200);
    expect(targetLi.classList.contains('footnote-target')).toBe(false);

    editor.destroy();
  });

  it('falls back to the list block when the footnote has no layout box', () => {
    const harness = makeScrollHarness();
    const editor = new Editor({
      content: contentWithTwoFootnotes,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });

    const footnotesBlock = editor.view.dom.querySelector('ol');
    const targetLi = footnotesBlock?.querySelector('li[data-id="fn2"]');
    expect(targetLi).not.toBeNull();

    const rects = new Map([
      [footnotesBlock, { ...emptyRect, top: 5000, height: 400, bottom: 5400 }],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        const rect = rects.get(this);
        if (!rect) return emptyRect;
        const top = rect.top - window.scrollY;
        return { ...rect, top, bottom: top + rect.height };
      }
    );

    expect(() => {
      editor.commands.focusFootnote('fn2');
      harness.drain();
    }).not.toThrow();
    expect(window.scrollY).toBeGreaterThan(4000);

    editor.destroy();
  });

  it('clears the previous highlight when another footnote is clicked', () => {
    vi.useFakeTimers();
    const harness = makeScrollHarness();
    const editor = new Editor({
      content: contentWithTwoFootnotes,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });

    const block = editor.view.dom.querySelector('ol');
    const first = block?.querySelector('li[data-id="fn1"]');
    const second = block?.querySelector('li[data-id="fn2"]');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    const rects = new Map([
      [block, { ...emptyRect, top: 5000, height: 400, bottom: 5400 }],
      [first, { ...emptyRect, top: 5100, height: 40, bottom: 5140 }],
      [second, { ...emptyRect, top: 5300, height: 40, bottom: 5340 }],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        const rect = rects.get(this);
        if (!rect) return emptyRect;
        const top = rect.top - window.scrollY;
        return { ...rect, top, bottom: top + rect.height };
      }
    );

    editor.commands.focusFootnote('fn1');
    harness.drain();
    expect(first.classList.contains('footnote-target')).toBe(true);

    vi.advanceTimersByTime(100);
    editor.commands.focusFootnote('fn2');
    harness.drain();
    expect(second.classList.contains('footnote-target')).toBe(true);

    vi.advanceTimersByTime(1100);
    expect(first.classList.contains('footnote-target')).toBe(false);
    expect(second.classList.contains('footnote-target')).toBe(true);

    vi.advanceTimersByTime(100);
    expect(second.classList.contains('footnote-target')).toBe(false);

    editor.destroy();
  });

  it('focus does not yank the page back to the top before the footnote glide lands', () => {
    // focus() defaults to scrollIntoView:true. Its delayedFocus rAF asks
    // ProseMirror to scroll the selection into view natively, which competes
    // with the glide below and can snap the page back to the reference at the
    // top. Mirror the known-good heading jump: disable that native scroll.
    const frames = [];
    let now = 0;
    vi.stubGlobal('requestAnimationFrame', (cb) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      writable: true,
      value: 3000,
    });
    vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => {
      window.scrollY = Math.max(0, y);
    });
    // jsdom's scrollBy is a no-op; make it really move the page so the
    // focus-induced native scroll is observable. ProseMirror's
    // scrollRectIntoView uses scrollBy for the document scroller.
    const scrollBySpy = vi.spyOn(window, 'scrollBy').mockImplementation((_x, y) => {
      window.scrollY = Math.max(0, window.scrollY + y);
    });
    vi.spyOn(window, 'matchMedia').mockImplementation(() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));

    // Attach to the document so ProseMirror's scrollRectIntoView can walk up
    // to document.body (where it scrolls the window).
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const editor = new Editor({
      element: mount,
      content: contentWithTwoFootnotes,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });

    const block = editor.view.dom.querySelector('ol');
    const targetLi = block?.querySelector('li[data-id="fn2"]');
    expect(targetLi).not.toBeNull();

    const rects = new Map([
      [block, { ...emptyRect, top: 5000, height: 400, bottom: 5400 }],
      [targetLi, { ...emptyRect, top: 5300, height: 40, bottom: 5340 }],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        const rect = rects.get(this);
        if (!rect) return emptyRect;
        const top = rect.top - window.scrollY;
        return { ...rect, top, bottom: top + rect.height };
      }
    );

    // jsdom has no DOM selection, so give ProseMirror a real focus node inside
    // the editor; otherwise scrollToSelection bails before measuring anything.
    vi.spyOn(editor.view, 'domSelectionRange').mockReturnValue({
      focusNode: targetLi,
      anchorNode: targetLi,
      focusOffset: 0,
      anchorOffset: 0,
    });
    // Give the native scroll a measurable selection rect; with jsdom's zero
    // rects ProseMirror skips scrolling and the race would be invisible.
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
      top: -100000,
      bottom: -99980,
      left: 10,
      right: 30,
    });

    const scrolledIntoView = [];
    const dispatch = editor.view.dispatch.bind(editor.view);
    vi.spyOn(editor.view, 'dispatch').mockImplementation((...args) => {
      if (args[0]?.scrolledIntoView) scrolledIntoView.push(args[0]);
      return dispatch(...args);
    });

    editor.commands.focusFootnote('fn2');

    // frames[0] is focus()'s delayedFocus callback.
    const focusFrame = frames.shift();
    expect(focusFrame).toBeTypeOf('function');
    now += 16;
    focusFrame(now);

    // The focus call must not trigger a native scroll back to the top.
    expect(scrolledIntoView).toHaveLength(0);
    expect(scrollBySpy).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(3000);

    // The glide still lands on the referenced footnote.
    for (let i = 0; i < 40 && frames.length; i += 1) {
      const frame = frames.shift();
      now += 16;
      frame(now);
    }
    expect(window.scrollY).toBeGreaterThan(4800);
    expect(window.scrollY).toBeLessThan(5000);

    editor.destroy();
    mount.remove();
  });

  it('keeps centering when the footnote item is re-rendered during the glide', () => {
    // Selecting a footnote makes ProseMirror re-render its list item. The
    // glide must follow the live <li>, not the node captured on click — a
    // detached node reports a zero rect and walks the page back to the top.
    const harness = makeScrollHarness();
    const editor = new Editor({
      content: contentWithTwoFootnotes,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });

    const block = editor.view.dom.querySelector('ol');
    const original = block?.querySelector('li[data-id="fn2"]');
    expect(original).not.toBeNull();
    const itemRect = { ...emptyRect, top: 5300, height: 40, bottom: 5340 };
    const rects = new Map([
      [block, { ...emptyRect, top: 5000, height: 400, bottom: 5400 }],
      [original, itemRect],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        const rect = rects.get(this);
        if (!rect) return emptyRect;
        const top = rect.top - window.scrollY;
        return { ...rect, top, bottom: top + rect.height };
      }
    );

    editor.commands.focusFootnote('fn2');

    const replacement = original.cloneNode(true);
    original.replaceWith(replacement);
    rects.delete(original);
    rects.set(replacement, itemRect);

    harness.drain();

    expect(window.scrollY).toBeGreaterThan(4800);
    expect(window.scrollY).toBeLessThan(5000);
    expect(replacement.classList.contains('footnote-target')).toBe(true);

    editor.destroy();
  });

  it('prevents the reference link from changing the hash', () => {
    const editor = new Editor({
      content,
      extensions: [Document, Paragraph, Text, Footnote, Footnotes, FootnoteReference],
      enableCoreExtensions: { paste: false, textDirection: false },
    });
    const link = editor.view.dom.querySelector('a.footnote-ref');
    expect(link).not.toBeNull();

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(event);

    // Without this, the hash change is treated as a route change and the app's
    // router hook resets the note scroll position to zero.
    expect(event.defaultPrevented).toBe(true);

    editor.destroy();
  });
});
