import * as SQLite from 'expo-sqlite';

import { getMemoryItemPhotoMark, initializeAppData, saveMemoryItemPhotoMark } from '../lib/database';

jest.mock('expo-sqlite', () => {
  const database = {
    execAsync: jest.fn().mockResolvedValue(undefined),
    getFirstAsync: jest.fn().mockResolvedValue({ count: 0 }),
    getAllAsync: jest.fn().mockResolvedValue([{ name: 'age_band' }, { name: 'detail' }]),
    runAsync: jest.fn().mockResolvedValue(undefined),
  };
  return { openDatabaseAsync: jest.fn().mockResolvedValue(database) };
});

jest.mock('../lib/fileStorage', () => ({
  deleteAllCapturedImages: jest.fn(),
  deleteCapturedImage: jest.fn(),
}));

test('parallel first-launch queries create the default profile once', async () => {
  await Promise.all(Array.from({ length: 5 }, () => initializeAppData()));
  const database = await SQLite.openDatabaseAsync('archangel.db');
  expect(database.runAsync).toHaveBeenCalledTimes(1);
  expect(database.runAsync).toHaveBeenCalledWith(
    expect.stringContaining('INSERT INTO user_profiles'), expect.any(Array)
  );
  expect(database.execAsync).toHaveBeenCalledWith(expect.stringContaining('ADD COLUMN vocabulary'));
  expect(database.execAsync).toHaveBeenCalledWith(expect.stringContaining('ADD COLUMN speaking_rate'));
});

test('saved-photo marks use a cascading child table and discard replaced photos', async () => {
  await initializeAppData();
  const database = await SQLite.openDatabaseAsync('archangel.db');
  expect(database.execAsync).toHaveBeenCalledWith(expect.stringMatching(
    /CREATE TABLE IF NOT EXISTS memory_item_photo_marks[\s\S]+?REFERENCES memory_items\(id\) ON DELETE CASCADE/
  ));
  expect(database.execAsync).toHaveBeenCalledWith(expect.stringContaining('WHEN OLD.image_uri IS NOT NEW.image_uri'));
});

test('loads a selected mark only for the active profile and exact item photo', async () => {
  const database = await SQLite.openDatabaseAsync('archangel.db');
  const region = { x: 0.25, y: 0.2, width: 0.3, height: 0.25 };
  jest.mocked(database.getFirstAsync).mockResolvedValueOnce(region).mockResolvedValueOnce({ ...region, width: 2 });
  const photo = 'file:///photos/original.jpg';
  await expect(getMemoryItemPhotoMark('cup', photo)).resolves.toEqual(region);
  expect(database.getFirstAsync).toHaveBeenLastCalledWith(
    expect.stringMatching(/item\.image_uri = marks\.image_uri[\s\S]+profile\.active = 1/), ['cup', photo]
  );
  await expect(getMemoryItemPhotoMark('cup', photo)).resolves.toBeNull();
});

test('atomically binds the mark to the current photo and rejects stale or invalid selections', async () => {
  const database = await SQLite.openDatabaseAsync('archangel.db');
  const region = { x: 0.25, y: 0.2, width: 0.3, height: 0.25 };
  const photo = 'file:///photos/original.jpg';
  jest.mocked(database.runAsync).mockResolvedValueOnce({ changes: 1, lastInsertRowId: 1 })
    .mockResolvedValueOnce({ changes: 0, lastInsertRowId: 1 });
  await expect(saveMemoryItemPhotoMark('cup', photo, region)).resolves.toBeUndefined();
  expect(database.runAsync).toHaveBeenLastCalledWith(
    expect.stringMatching(/profile\.active = 1[\s\S]+item\.id = \? AND item\.image_uri = \?[\s\S]+ON CONFLICT/),
    [region.x, region.y, region.width, region.height, 'cup', photo]
  );
  await expect(saveMemoryItemPhotoMark('cup', photo, region)).rejects.toThrow('The saved photo has changed');
  await expect(saveMemoryItemPhotoMark('cup', photo, { ...region, x: NaN })).rejects.toThrow('Select a valid identifying mark');
});
