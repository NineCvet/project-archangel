import * as FileSystem from 'expo-file-system';

const ROOT = `${FileSystem.documentDirectory ?? ''}archangel/`;

async function ensureDirectory(path: string) {
  const info = await FileSystem.getInfoAsync(path);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(path, { intermediates: true });
  }
}

export async function saveCapturedImage(sourceUri: string, folder: 'items' | 'rooms') {
  if (!FileSystem.documentDirectory) {
    return sourceUri;
  }

  const folderUri = `${ROOT}${folder}/`;
  await ensureDirectory(folderUri);

  const extension = sourceUri.match(/\.([a-z0-9]{2,5})(?:\?|$)/i)?.[1]?.toLowerCase();
  const safeExtension = extension && ['jpg', 'jpeg', 'png', 'webp', 'heic'].includes(extension)
    ? extension
    : 'jpg';
  const destination = `${folderUri}${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExtension}`;
  await FileSystem.copyAsync({ from: sourceUri, to: destination });
  return destination;
}

export async function deleteAllCapturedImages() {
  if (FileSystem.documentDirectory) {
    await FileSystem.deleteAsync(ROOT, { idempotent: true });
  }
}

export async function deleteCapturedImage(uri: string | null) {
  const relative = uri && FileSystem.documentDirectory && uri.startsWith(ROOT)
    ? uri.slice(ROOT.length)
    : '';
  if (uri && /^(items|rooms)\/[^/\\]+$/.test(relative) && !relative.includes('..')) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  }
}
