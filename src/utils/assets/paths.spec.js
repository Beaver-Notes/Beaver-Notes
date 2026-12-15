import { describe, expect, it } from 'vitest';
import {
  isLinkHref,
  isLocalAssetSrc,
  localAssetFileName,
} from '@/utils/assets/paths.js';

describe('isLocalAssetSrc', () => {
  it('treats a relative ref as a file next to the document', () => {
    for (const src of ['a.png', 'images/a.png', './a.png', '../assets/a b.png']) {
      expect(isLocalAssetSrc(src)).toBe(true);
    }
  });

  it('keeps every URL and app-scheme src out of the local copy path', () => {
    for (const src of [
      'https://example.com/a.png',
      'http://example.com/a.png',
      '//cdn.example.com/a.png',
      'data:image/png;base64,AAAA',
      'blob:550e8400',
      'assets://note1/a.png',
      'file-assets://note1/a.pdf',
      'resource://abc123',
      '',
    ]) {
      expect(isLocalAssetSrc(src)).toBe(false);
    }
  });
});

describe('localAssetFileName', () => {
  it('decodes the file name an asset URL points at', () => {
    expect(localAssetFileName('images/a%20b.png')).toBe('a b.png');
    expect(localAssetFileName('images/a.png?raw=true')).toBe('a.png');
    expect(localAssetFileName('images/a.png#page=2')).toBe('a.png');
    expect(localAssetFileName('a.png')).toBe('a.png');
  });

  it('keeps a name it cannot decode', () => {
    expect(localAssetFileName('images/100%.png')).toBe('100%.png');
    expect(localAssetFileName('')).toBe('');
  });
});

describe('isLinkHref', () => {
  it('recognizes link targets', () => {
    for (const href of [
      'https://example.com',
      'http://example.com',
      'mailto:hi@example.com',
      '#top',
      'note://note1',
      '//example.com/x',
    ]) {
      expect(isLinkHref(href)).toBe(true);
    }
  });

  it('refuses a file next to the note and every other scheme', () => {
    for (const href of [
      'docs/a.pdf',
      'a.pdf',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      '',
    ]) {
      expect(isLinkHref(href)).toBe(false);
    }
  });
});
