import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IMAGE_PREP_SIZE,
  prepareImage,
  squareCropRect,
} from '../prepareImage';

describe('image prep utility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('computes a centered square crop and 256px target', () => {
    expect(squareCropRect(800, 500)).toEqual({
      sx: 150,
      sy: 0,
      sw: 500,
      sh: 500,
      dx: 0,
      dy: 0,
      dw: IMAGE_PREP_SIZE,
      dh: IMAGE_PREP_SIZE,
    });
    expect(squareCropRect(300, 900, 128)).toEqual({
      sx: 0,
      sy: 300,
      sw: 300,
      sh: 300,
      dx: 0,
      dy: 0,
      dw: 128,
      dh: 128,
    });
    expect(() => squareCropRect(0, 100)).toThrow();
  });

  it('rejects non-image files and resizes/compresses through canvas', async () => {
    await expect(prepareImage({ type: 'application/pdf' })).rejects.toThrow(
      'Choose an image file.',
    );

    const drawImage = vi.fn();
    const getContext = vi.fn(() => ({
      drawImage,
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
    }));
    const toBlob = vi.fn((cb) => cb(new Blob(['small'], { type: 'image/jpeg' })));
    const createElement = vi.spyOn(document, 'createElement').mockReturnValue({
      width: 0,
      height: 0,
      getContext,
      toBlob,
    });
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 800, height: 500, close: vi.fn() })),
    );

    const result = await prepareImage({ type: 'image/png' }, { size: 256 });
    expect(createElement).toHaveBeenCalledWith('canvas');
    expect(getContext).toHaveBeenCalledWith('2d');
    expect(drawImage).toHaveBeenCalledWith(
      expect.any(Object),
      150,
      0,
      500,
      500,
      0,
      0,
      256,
      256,
    );
    expect(result.width).toBe(256);
    expect(result.height).toBe(256);
    expect(result.blob).toBeInstanceOf(Blob);
    expect(result.type).toBe('image/jpeg');
  });

  it('retries at lower quality when the compressed blob is over the limit', async () => {
    const blobs = [
      new Blob(['x'.repeat(900)], { type: 'image/jpeg' }),
      new Blob(['x'.repeat(100)], { type: 'image/jpeg' }),
    ];
    let call = 0;
    const toBlob = vi.fn((cb) => cb(blobs[call++]));
    vi.spyOn(document, 'createElement').mockReturnValue({
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob,
    });
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 100, height: 100 })),
    );

    const result = await prepareImage({ type: 'image/png' }, { maxBytes: 500 });
    expect(toBlob).toHaveBeenCalledTimes(2);
    expect(result.size).toBe(100);
  });
});
