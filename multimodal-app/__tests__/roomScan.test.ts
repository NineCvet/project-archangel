import { Platform } from 'react-native';

import { createFallbackLayout, getRoomScanCapabilities, startNativeRoomScan } from '../lib/roomScan';

test('a saved room photo does not invent geometry or a safe path', () => {
  const layout = JSON.parse(createFallbackLayout('Kitchen', 'file:///photo.jpg'));
  expect(layout.mode).toBe('photo');
  expect(layout.zones).toEqual([]);
  expect(layout.note).toMatch(/no room geometry or safe path/i);
});

test('Android without the native scanner offers the photo fallback', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    await expect(getRoomScanCapabilities()).resolves.toMatchObject({
      platform: 'android',
      arAvailable: false,
      depthAvailable: false,
      reason: expect.stringMatching(/photo scan fallback/i),
    });
    await expect(startNativeRoomScan('kitchen')).rejects.toThrow('ARCore room scanner is not available');
  } finally {
    platform.restore();
  }
});
