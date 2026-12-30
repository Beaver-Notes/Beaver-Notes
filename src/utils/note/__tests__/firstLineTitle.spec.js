import { describe, it, expect } from 'vitest';
import {
  extractFirstLineTitle,
  buildFirstLineNode,
  shouldMigrateTitle,
  prependTitleToContent,
} from '../firstLineTitle.js';

const doc = (...nodes) => ({ type: 'doc', content: nodes });
const p = (...text) => ({
  type: 'paragraph',
  content: text.map((t) => ({ type: 'text', text: t })),
});

describe('extractFirstLineTitle', () => {
  it('returns the plain text of the first block', () => {
    expect(extractFirstLineTitle(doc(p('Hello'), p('World')))).toBe('Hello');
  });

  it('joins multiple text nodes in the first block', () => {
    expect(extractFirstLineTitle(doc(p('Hello ', 'there')))).toBe('Hello there');
  });

  it('trims whitespace', () => {
    expect(extractFirstLineTitle(doc(p('  Title  ')))).toBe('Title');
  });

  it('returns empty for an empty document', () => {
    expect(extractFirstLineTitle(doc())).toBe('');
    expect(extractFirstLineTitle({ type: 'doc', content: [] })).toBe('');
  });

  it('returns empty when the first block has no text', () => {
    expect(extractFirstLineTitle(doc({ type: 'paragraph' }))).toBe('');
  });

  it('handles a bare content array', () => {
    expect(extractFirstLineTitle([p('Title')])).toBe('Title');
  });
});

describe('buildFirstLineNode', () => {
  it('builds a paragraph with a single text child', () => {
    expect(buildFirstLineNode('Title')).toEqual({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Title' }],
    });
  });

  it('builds an empty paragraph for empty text', () => {
    expect(buildFirstLineNode('')).toEqual({ type: 'paragraph', content: [] });
  });
});

describe('shouldMigrateTitle', () => {
  it('is false when there is no title', () => {
    expect(shouldMigrateTitle({ title: '', content: doc(p('Body')) })).toBe(false);
  });

  it('is false when the first line already equals the title', () => {
    expect(shouldMigrateTitle({ title: 'Title', content: doc(p('Title')) })).toBe(false);
  });

  it('is true when the first line differs from the title', () => {
    expect(shouldMigrateTitle({ title: 'Title', content: doc(p('Body')) })).toBe(true);
  });

  it('is true when the body is empty but a title exists', () => {
    expect(shouldMigrateTitle({ title: 'Title', content: doc() })).toBe(true);
  });

  it('is false for a null note', () => {
    expect(shouldMigrateTitle(null)).toBe(false);
  });
});

describe('prependTitleToContent', () => {
  it('inserts the title as the first paragraph', () => {
    const note = { title: 'Title', content: doc(p('Body')) };
    expect(prependTitleToContent(note)).toEqual(
      doc(buildFirstLineNode('Title'), p('Body')),
    );
  });

  it('returns the content unchanged when no migration is needed', () => {
    const note = { title: 'Title', content: doc(p('Title'), p('Body')) };
    expect(prependTitleToContent(note)).toEqual(doc(p('Title'), p('Body')));
  });

  it('returns undefined content for a null note', () => {
    expect(prependTitleToContent(null)).toBeUndefined();
  });

  it('is idempotent: running twice does not duplicate the line', () => {
    const once = prependTitleToContent({ title: 'T', content: doc(p('B')) });
    const twice = prependTitleToContent({ title: 'T', content: once });
    expect(twice).toEqual(once);
  });
});