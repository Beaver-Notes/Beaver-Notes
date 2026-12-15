import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Heading from '@tiptap/extension-heading';
import Text from '@tiptap/extension-text';
import { TextDirection } from '../index.js';

const PERSIAN = 'سلام، این یک متن تستی است.';

const editors = [];

function make(content = '', options = {}) {
  const editor = new Editor({
    extensions: [
      Document,
      Paragraph,
      Heading,
      Text,
      TextDirection.configure({
        types: ['paragraph', 'heading'],
        ...options,
      }),
    ],
    content,
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  while (editors.length) {
    const editor = editors.pop();
    if (!editor.isDestroyed) editor.destroy();
  }
});

describe('text direction (issue #444)', () => {
  it('renders dir="auto" so loaded RTL text is laid out right', () => {
    const editor = make(`<p>${PERSIAN}</p><p>hello world</p>`);

    expect(editor.getHTML()).toBe(
      `<p dir="auto">${PERSIAN}</p><p dir="auto">hello world</p>`
    );
  });

  it('keeps auto out of the stored content, so no note is rewritten', () => {
    const editor = make(`<p>${PERSIAN}</p>`);

    // Undefined attributes are dropped when the note is serialised to JSON.
    expect(JSON.stringify(editor.getJSON())).not.toContain('"dir"');
  });

  it('keeps an explicit direction parsed from content', () => {
    const editor = make('<p dir="rtl">hello world</p>');

    expect(editor.getHTML()).toBe('<p dir="rtl">hello world</p>');
  });

  it('pins every block when the note has its own direction', () => {
    const editor = make(`<p>${PERSIAN}</p>`, { defaultDirection: 'rtl' });

    expect(editor.getHTML()).toBe(`<p dir="rtl">${PERSIAN}</p>`);
  });

  it('sets and unsets the direction per block', () => {
    const editor = make('<p>hello world</p>');

    editor.commands.setTextDirection('rtl');
    expect(editor.getHTML()).toBe('<p dir="rtl">hello world</p>');

    editor.commands.unsetTextDirection();
    expect(editor.getHTML()).toBe('<p dir="auto">hello world</p>');
  });

  it('rejects an unknown direction', () => {
    const editor = make('<p>hello world</p>');

    expect(editor.commands.setTextDirection('rtl;evil')).toBe(false);
    expect(editor.getHTML()).toBe('<p dir="auto">hello world</p>');
  });

  it('applies the direction to headings too', () => {
    const editor = make('<h1>hello world</h1>');

    editor.commands.setTextDirection('rtl');
    expect(editor.getHTML()).toBe('<h1 dir="rtl">hello world</h1>');
  });
});
