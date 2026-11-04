import { NativeModules, Platform } from 'react-native';

import type { RoomScanCapabilities } from './types';

type NativeRoomScanner = {
  getCapabilities?: () => Promise<RoomScanCapabilities>;
  startRoomScan?: (roomId: string) => Promise<{ layoutJson: string; previewUri?: string | null }>;
};

const nativeScanner = NativeModules.ArchangelRoomScanner as NativeRoomScanner | undefined;

export async function getRoomScanCapabilities(): Promise<RoomScanCapabilities> {
  if (Platform.OS !== 'android') {
    return {
      platform: Platform.OS,
      arAvailable: false,
      depthAvailable: false,
      reason: 'AR room scan is implemented Android-first. Use photo scan on this platform.',
    };
  }

  if (!nativeScanner?.getCapabilities) {
    return {
      platform: Platform.OS,
      arAvailable: false,
      depthAvailable: false,
      reason: 'Android ARCore bridge is not installed yet. Photo scan fallback is available.',
    };
  }

  return nativeScanner.getCapabilities();
}

export async function startNativeRoomScan(roomId: string) {
  if (!nativeScanner?.startRoomScan) {
    throw new Error('ARCore room scanner is not available in this build.');
  }

  return nativeScanner.startRoomScan(roomId);
}

export function createFallbackLayout(roomName: string, photoUri: string | null) {
  return JSON.stringify(
    {
      version: 1,
      mode: 'photo',
      roomName,
      capturedPhoto: photoUri,
      zones: [
        { id: 'left', label: 'Left side', confidence: 0.45 },
        { id: 'center', label: 'Center path', confidence: 0.45 },
        { id: 'right', label: 'Right side', confidence: 0.45 },
      ],
      note: 'Fallback layout created from a room photo. AR depth measurements can replace this when ARCore is available.',
    },
    null,
    2
  );
}
