import * as FileSystem from 'expo-file-system';

import { deleteCapturedImage } from '../lib/fileStorage';

jest.mock('expo-file-system', () => ({
  documentDirectory: 'file:///app/documents/',
  deleteAsync: jest.fn().mockResolvedValue(undefined),
}));

test('deleting a memory never deletes a photo outside Archangel storage', async () => {
  await deleteCapturedImage('file:///other-app/private.jpg');
  await deleteCapturedImage('file:///app/documents/archangel/items/../other.jpg');
  await deleteCapturedImage(null);
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();

  await deleteCapturedImage('file:///app/documents/archangel/items/photo.jpg');
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
    'file:///app/documents/archangel/items/photo.jpg', { idempotent: true }
  );
});
