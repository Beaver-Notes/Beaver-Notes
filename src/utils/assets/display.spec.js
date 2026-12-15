import { describe, expect, it, vi, beforeEach } from 'vitest';

const needsHttpAssetOrigin = vi.fn();

vi.mock('@/lib/tauri/runtime.js', () => ({
  needsHttpAssetOrigin: () => needsHttpAssetOrigin(),
}));

async function loadDisplay() {
  return import('@/utils/assets/display.js');
}

beforeEach(() => {
  vi.resetModules();
  needsHttpAssetOrigin.mockReset();
});

describe('displayAssetSource (issue #479)', () => {
  it('keeps the canonical ref where the webview resolves the scheme itself', async () => {
    needsHttpAssetOrigin.mockReturnValue(false);
    const { displayAssetSource } = await loadDisplay();

    expect(displayAssetSource('assets://n1/a.png')).toBe('assets://n1/a.png');
    expect(displayAssetSource('file-assets://n1/a b.pdf')).toBe(
      'file-assets://n1/a b.pdf',
    );
  });

  it('serves assets:// over http://assets.localhost on Windows and Android', async () => {
    needsHttpAssetOrigin.mockReturnValue(true);
    const { displayAssetSource } = await loadDisplay();

    expect(displayAssetSource('assets://n1/a.png')).toBe(
      'http://assets.localhost/n1/a.png',
    );
    expect(displayAssetSource('file-assets://n1/paper.pdf')).toBe(
      'http://file-assets.localhost/n1/paper.pdf',
    );
  });

  it('leaves every other src alone on Windows', async () => {
    needsHttpAssetOrigin.mockReturnValue(true);
    const { displayAssetSource } = await loadDisplay();

    for (const src of [
      'https://example.com/a.png',
      'http://example.com/a.png',
      'data:image/png;base64,AAA=',
      'blob:550e8400',
      '',
      'note://n2',
    ]) {
      expect(displayAssetSource(src)).toBe(src);
    }
  });

  it('does not rewrite a ref that only looks like a scheme', async () => {
    needsHttpAssetOrigin.mockReturnValue(true);
    const { displayAssetSource } = await loadDisplay();

    expect(displayAssetSource('assets:/n1/a.png')).toBe('assets:/n1/a.png');
    expect(displayAssetSource('xassets://n1/a.png')).toBe('xassets://n1/a.png');
    expect(displayAssetSource(undefined)).toBe('');
  });
});
