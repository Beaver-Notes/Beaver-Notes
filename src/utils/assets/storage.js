
import { backend, path } from '@/lib/tauri-bridge';
import { copyPath } from '@/lib/native/fs';
import { getAppDirectory } from '@/lib/native/app';
import { base64ToUint8Array } from '@/utils/helpers/index.js';
import { speed } from '@/utils/speed.js';

function sourceFileName(file) {
  if (typeof file === 'string') {
    return path.basename(file);
  }
  return file?.name || 'file';
}

/** Display name for a picked/dropped file (string path or File). */
export function assetFileName(file) {
  return sourceFileName(file);
}

async function readFileAsBytes(file) {
  if (typeof file === 'string') {
    const base64 = await backend.invoke('fs:readData', file);
    return base64ToUint8Array(base64);
  }

  return new Promise((resolve, reject) => {
    const fileReader = new FileReader();
    fileReader.onload = () => {
      resolve(new Uint8Array(fileReader.result));
    };
    fileReader.onerror = (error) => {
      reject(error);
    };
    fileReader.readAsArrayBuffer(file);
  });
}

async function readFileAsUint32(file) {
  if (typeof file === 'string') {
    const base64 = await backend.invoke('fs:readData', file);
    return base64ToUint8Array(base64);
  }

  return new Promise((resolve, reject) => {
    const fileReader = new FileReader();
    fileReader.onload = (event) => {
      const result = event.target.result;
      const paddedLength = Math.ceil(result.byteLength / 4) * 4;
      const paddedBuffer = new ArrayBuffer(paddedLength);
      const paddedView = new Uint8Array(paddedBuffer);
      paddedView.set(new Uint8Array(result));
      const uint32View = new Uint32Array(paddedBuffer);
      resolve(uint32View);
    };
    fileReader.onerror = (event) => {
      reject(event);
    };
    fileReader.readAsArrayBuffer(file);
  });
}

function randomToken() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to Math.random
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function createFileDestination(file, id) {
  const appDirectory = await getAppDirectory();
  const { ext, name } = path.parse(sourceFileName(file));
  const displayName = `${name}${ext}`;
  // Store under a unique name so two devices attaching different files with
  // the same display name never overwrite each other's asset slot/key. The
  // node's fileName attribute keeps the user-facing original name.
  const storedBase = await sha256Hex(`${displayName}:${Date.now()}:${randomToken()}`);
  const fileName = `${storedBase}${ext}`;
  const assetsPath = path.join(appDirectory, 'assets', id);
  await backend.invoke('fs:ensureDir', assetsPath);
  const destPath = path.join(assetsPath, fileName);
  return { destPath, fileName, displayName };
}

export async function saveFile(file, id) {
  if (!id) {
    throw new Error('Cannot save file asset: missing note id');
  }
  const t = speed('asset_save_file');
  try {
    const { fileName, displayName, destPath } = await createFileDestination(file, id);
    if (typeof file === 'string') {
      // Rust streams the encrypt; the file never enters the WebView.
      await copyPath(file, destPath);
    } else {
      const contentUint8Array = await readFileAsBytes(file);
      await backend.invoke('fs:writeFile', {
        data: contentUint8Array,
        path: destPath,
      });
    }
    const relativePath = `assets://${id}/${fileName}`;
    t?.end();
    return { fileName: displayName, storedFileName: fileName, relativePath };
  } catch (error) {
    console.error(error);
    throw new Error('Failed to save file', { cause: error });
  }
}

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function createImageDestination(file, id, timestamp) {
  const appDirectory = await getAppDirectory();
  const { ext, name } = path.parse(sourceFileName(file));
  const fileName = `${await sha256Hex(name + timestamp + randomToken())}${ext}`;
  const assetsPath = path.join(appDirectory, 'assets', id);
  await backend.invoke('fs:ensureDir', assetsPath);
  const destPath = path.join(assetsPath, fileName);
  return { destPath, fileName };
}

async function copyImage(file, id, timestamp) {
  const ts = timestamp || Date.now();
  const { fileName, destPath } = await createImageDestination(file, id, ts);
  if (typeof file === 'string') {
    // Rust streams the encrypt; the file never enters the WebView.
    await copyPath(file, destPath);
  } else {
    const content = await readFileAsUint32(file);
    await backend.invoke('fs:writeFile', {
      data: content,
      path: destPath,
    });
  }

  return { destPath, fileName };
}

export default copyImage;
export { copyImage as writeImageFile };
