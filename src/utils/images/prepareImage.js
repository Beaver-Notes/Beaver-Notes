// Client-side image prep for profile / workspace / organisation images:
// center-square crop, resize to 256px and compress before upload.

export const IMAGE_PREP_SIZE = 256;
const IMAGE_PREP_MAX_BYTES = 512 * 1024;
const IMAGE_PREP_TYPE = 'image/jpeg';
const QUALITIES = [0.86, 0.72, 0.6, 0.45];

export function squareCropRect(width, height, size = IMAGE_PREP_SIZE) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error('Image dimensions are invalid.');
  }
  const side = Math.min(w, h);
  return {
    sx: (w - side) / 2,
    sy: (h - side) / 2,
    sw: side,
    sh: side,
    dx: 0,
    dy: 0,
    dw: size,
    dh: size,
  };
}

async function loadImageSource(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, cleanup: () => bitmap.close?.() };
    } catch {
      // Fall through to the HTMLImageElement path (some webviews lack it).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not read that image.'));
      img.src = url;
    });
    return {
      source: image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Could not process that image.'))),
        type,
        quality,
      );
      return;
    }
    if (typeof canvas.convertToBlob === 'function') {
      canvas.convertToBlob({ type, quality }).then(resolve, reject);
      return;
    }
    reject(new Error('Image processing is not available.'));
  });
}

export async function prepareImage(
  file,
  { size = IMAGE_PREP_SIZE, maxBytes = IMAGE_PREP_MAX_BYTES, type = IMAGE_PREP_TYPE } = {},
) {
  if (!file || typeof file !== 'object' || !String(file.type || '').startsWith('image/')) {
    throw new Error('Choose an image file.');
  }
  if (typeof document === 'undefined') {
    throw new Error('Image processing is not available.');
  }
  const loaded = await loadImageSource(file);
  try {
    const crop = squareCropRect(loaded.width, loaded.height, size);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext?.('2d');
    if (!ctx) throw new Error('Image processing is not available.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      loaded.source,
      crop.sx,
      crop.sy,
      crop.sw,
      crop.sh,
      crop.dx,
      crop.dy,
      crop.dw,
      crop.dh,
    );
    let blob = null;
    for (const quality of QUALITIES) {
      blob = await canvasToBlob(canvas, type, quality);
      if (blob.size <= maxBytes) break;
    }
    if (!blob) throw new Error('Could not process that image.');
    if (blob.size > maxBytes) {
      throw new Error('That image is too large even after compression.');
    }
    return {
      blob,
      width: size,
      height: size,
      type: blob.type || type,
      size: blob.size,
    };
  } finally {
    loaded.cleanup?.();
  }
}
