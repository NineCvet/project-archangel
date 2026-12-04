import * as FileSystem from 'expo-file-system';
import { Platform } from 'react-native';

import { loadPhotoReplay, stagedPhotoUri } from '../lib/photoReplay';

jest.mock('expo-file-system', () => ({
  cacheDirectory: 'file:///app/cache/',
  getInfoAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
}));

const cache = 'file:///app/cache/archangel-replay/';
const getInfo = jest.mocked(FileSystem.getInfoAsync);
const readInput = jest.mocked(FileSystem.readAsStringAsync);

beforeEach(() => {
  jest.resetAllMocks();
  jest.replaceProperty(Platform, 'OS', 'android');
  getInfo.mockImplementation(async (uri) => ({
    exists: true, isDirectory: false, size: 16, modificationTime: 0, uri,
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('reads a staged item scene and optional D1 reference with no extra filesystem access', async () => {
  readInput.mockResolvedValue(JSON.stringify({
    file: 'scene.jpg', request: '  Find my Stanley Cup  ', reference: 'reference.webp',
  }));

  await expect(loadPhotoReplay()).resolves.toEqual({
    file: 'scene.jpg', mode: 'item', request: 'Find my Stanley Cup', reference: 'reference.webp',
  });
  expect(readInput).toHaveBeenCalledWith(`${cache}input.json`);
  expect(getInfo.mock.calls).toEqual([[`${cache}scene.jpg`], [`${cache}reference.webp`]]);
});

test('replays a general scene without an item request', async () => {
  readInput.mockResolvedValue('{"file":"empty-desk.png","mode":"scene"}');
  await expect(loadPhotoReplay()).resolves.toMatchObject({ file: 'empty-desk.png', mode: 'scene', request: '' });
});

test('loads multiple staged references and a replay-only normalized region', async () => {
  const oracleRegion = { x: 0.2, y: 0.25, width: 0.2, height: 0.5 };
  const fixture = { file: 'scene.jpg', request: 'Find my Stanley', references: ['front.jpg', 'side.jpg'], oracleRegion };
  readInput.mockResolvedValue(JSON.stringify(fixture));
  await expect(loadPhotoReplay()).resolves.toMatchObject(fixture);
  expect(getInfo.mock.calls).toEqual([[`${cache}scene.jpg`], [`${cache}front.jpg`], [`${cache}side.jpg`]]);
  readInput.mockResolvedValue(JSON.stringify({ ...fixture, oracleRegion: { ...oracleRegion, y: 0.6 } }));
  await expect(loadPhotoReplay()).rejects.toThrow('normalized replay region');
  readInput.mockResolvedValue(JSON.stringify({ ...fixture, reference: 'front.jpg' }));
  await expect(loadPhotoReplay()).rejects.toThrow('distinct staged references');
});

test('uses the saved reference mark and staged tracking frames from the replay', async () => {
  const referenceMarkRegion = { x: 0.48, y: 0.41, width: 0.07, height: 0.08 };
  const trackingFrames = [{ file: 'shift.png', atMs: 120 }, { file: 'hidden.png', atMs: 420 }];
  const fixture = { file: 'scene.jpg', request: 'Find my Stanley', reference: 'front.jpg', referenceMarkRegion, trackingFrames };
  readInput.mockResolvedValue(JSON.stringify(fixture));
  await expect(loadPhotoReplay()).resolves.toMatchObject(fixture);
  expect(getInfo.mock.calls.map(([uri]) => uri).sort()).toEqual([`${cache}front.jpg`, `${cache}hidden.png`, `${cache}scene.jpg`, `${cache}shift.png`]);

  readInput.mockResolvedValue(JSON.stringify({ ...fixture, reference: undefined }));
  await expect(loadPhotoReplay()).rejects.toThrow('first replay reference');
  readInput.mockResolvedValue(JSON.stringify({ ...fixture, trackingFrames: [...trackingFrames].reverse() }));
  await expect(loadPhotoReplay()).rejects.toThrow('increasing times');
});

test.each(['../photo.jpg', 'file:///sdcard/photo.jpg', 'sub\\photo.jpg', 'photo.png\n', 'photo.svg'])(
  'rejects a filename outside the staged raster-image convention (%j)',
  async (file) => {
    await expect(stagedPhotoUri(file)).rejects.toThrow('Use a staged JPEG, PNG, or WebP filename.');
    expect(getInfo).not.toHaveBeenCalled();
  },
);

test('rejects an item manifest without a request and a missing staged image', async () => {
  readInput.mockResolvedValue('{"file":"scene.jpg","request":"  "}');
  await expect(loadPhotoReplay()).rejects.toThrow('Enter an item request');

  getInfo.mockResolvedValue({ exists: false, isDirectory: false, uri: `${cache}missing.jpg` });
  await expect(stagedPhotoUri('missing.jpg')).rejects.toThrow('missing or empty');
});
