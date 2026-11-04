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

  const extension = sourceUri.split('.').pop()?.split('?')[0] || 'jpg';
  const destination = `${folderUri}${Date.now()}.${extension}`;
  await FileSystem.copyAsync({ from: sourceUri, to: destination });
  return destination;
}
