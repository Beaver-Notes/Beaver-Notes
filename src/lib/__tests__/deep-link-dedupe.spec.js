import { describe, expect, it } from 'vitest';
import { createDeepLinkDeduper } from '../deep-link-dedupe.js';

describe('createDeepLinkDeduper', () => {
  it('drops the duplicate delivery of the same deep link within the window', () => {
    const shouldHandle = createDeepLinkDeduper(3000);
    expect(shouldHandle('beaver-notes://sso-complete?code=abc', 1000)).toBe(true);
    expect(shouldHandle('beaver-notes://sso-complete?code=abc', 1001)).toBe(false);
    expect(shouldHandle('beaver-notes://join-ws/other', 1002)).toBe(true);
    expect(shouldHandle('beaver-notes://sso-complete?code=abc', 1003)).toBe(true);
    expect(shouldHandle('beaver-notes://sso-complete?code=abc', 3999)).toBe(false);
    expect(shouldHandle('beaver-notes://sso-complete?code=abc', 4004)).toBe(true);
  });

  it('ignores empty payloads', () => {
    const shouldHandle = createDeepLinkDeduper();
    expect(shouldHandle('', 1000)).toBe(false);
    expect(shouldHandle(null, 1000)).toBe(false);
  });
});
