import { CameraView, useCameraPermissions } from 'expo-camera';
import * as FileSystem from 'expo-file-system';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { CameraBackButton } from '@/components/archangel/CameraBackButton';
import { palette } from '@/components/archangel/theme';
import { addMemoryItem, getRooms, saveRoomScan } from '@/lib/database';
import { markActivePhase } from '@/lib/experimentLog';
import { deleteCapturedImage, saveCapturedImage } from '@/lib/fileStorage';
import { createFallbackLayout, getRoomScanCapabilities, startNativeRoomScan } from '@/lib/roomScan';
import { speak } from '@/lib/speech';
import type { Room } from '@/lib/types';

type Mode = 'item' | 'room';

function logScanPhase(phase: string, details: Record<string, string | number | boolean>) {
  void markActivePhase(phase, details).catch(() => undefined);
}

export default function ScanScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: Mode; roomId?: string }>();
  const mode: Mode = params.mode === 'item' ? 'item' : 'room';
  const cameraRef = useRef<CameraView>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomId, setRoomId] = useState<string | null>(params.roomId ?? null);
  const [itemName, setItemName] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);

  const selectedRoom = useMemo(
    () => rooms.find((room) => room.id === roomId) ?? rooms[0],
    [roomId, rooms]
  );

  useEffect(() => {
    getRooms().then((nextRooms) => {
      setRooms(nextRooms);
      setRoomId((current) => current ?? nextRooms[0]?.id ?? null);
    }).catch((error) => {
      Alert.alert('Could not load rooms', error instanceof Error ? error.message : 'Please try again.');
    });
  }, []);

  async function takePhoto() {
    if (!cameraRef.current || !selectedRoom) {
      return;
    }
    if (mode === 'item' && !itemName.trim()) {
      Alert.alert('Item name required', 'Add the item name before saving its image.');
      return;
    }

    setBusy(true);
    logScanPhase('scan_start', { mode: mode === 'item' ? 'item_photo' : 'room_photo' });
    let capturedUri: string | null = null;
    let savedUri: string | null = null;
    let persisted = false;
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.7, shutterSound: true });
      if (!photo?.uri) throw new Error('The camera did not return an image.');
      capturedUri = photo.uri;
      if (mode === 'item') {
        savedUri = await saveCapturedImage(photo.uri, 'items');
        await addMemoryItem({
          name: itemName,
          roomId: selectedRoom.id,
          likelyZone: hint,
          notes: 'Saved from camera scan.',
          imageUri: savedUri,
        });
        persisted = true;
        logScanPhase('scan_complete', { mode: 'item_photo' });
        speak(`${itemName} memory saved.`);
        router.back();
        return;
      }

      savedUri = await saveCapturedImage(photo.uri, 'rooms');
      await saveRoomScan({
        roomId: selectedRoom.id,
        mode: 'photo',
        status: 'fallback',
        previewUri: savedUri,
        layoutJson: createFallbackLayout(selectedRoom.name, savedUri),
        notes: hint || 'Photo-based room layout saved.',
      });
      persisted = true;
      logScanPhase('scan_complete', { mode: 'room_photo' });
      speak(`${selectedRoom.name} room scan saved.`);
      router.back();
    } catch (error) {
      logScanPhase('scan_error', { mode: mode === 'item' ? 'item_photo' : 'room_photo' });
      if (!persisted) await deleteCapturedImage(savedUri).catch(() => undefined);
      Alert.alert('Photo was not saved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      if (capturedUri && FileSystem.documentDirectory) {
        await FileSystem.deleteAsync(capturedUri, { idempotent: true }).catch(() => undefined);
      }
      setBusy(false);
    }
  }

  async function startArScan() {
    if (!selectedRoom) {
      return;
    }

    setBusy(true);
    logScanPhase('scan_start', { mode: 'ar' });
    let savedPreview: string | null = null;
    try {
      const capabilities = await getRoomScanCapabilities();
      if (!capabilities.arAvailable) {
        logScanPhase('scan_unavailable', { mode: 'ar' });
        Alert.alert('AR scan unavailable', `${capabilities.reason}\n\nUse Capture Photo to save a fallback layout.`);
        return;
      }
      const result = await startNativeRoomScan(selectedRoom.id);
      if (result.previewUri) {
        savedPreview = await saveCapturedImage(result.previewUri, 'rooms').catch(() => null);
        await FileSystem.deleteAsync(result.previewUri, { idempotent: true }).catch(() => undefined);
      }
      await saveRoomScan({
        roomId: selectedRoom.id,
        mode: 'ar',
        status: 'saved',
        previewUri: savedPreview,
        layoutJson: result.layoutJson,
        notes: hint || 'ARCore room layout saved.',
      });
      try {
        const metrics = JSON.parse(result.layoutJson) as {
          depthMode?: string;
          depthMetrics?: { keyframes?: number; savedPoints?: number; confidentPixels?: number };
          trackingMetrics?: { trackingLossEvents?: number; coverageCells0_5m?: number };
          performanceMetrics?: { meanFrameWorkMs?: number; maxFrameWorkMs?: number };
        };
        const losses = metrics.trackingMetrics?.trackingLossEvents ?? 0;
        if (losses > 0) logScanPhase('tracking_lost', { count: losses });
        logScanPhase('scan_complete', {
          mode: 'ar',
          depthMode: metrics.depthMode ?? 'unknown',
          keyframes: metrics.depthMetrics?.keyframes ?? 0,
          savedPoints: metrics.depthMetrics?.savedPoints ?? 0,
          confidentPixels: metrics.depthMetrics?.confidentPixels ?? 0,
          trackingLossEvents: losses,
          coverageCells: metrics.trackingMetrics?.coverageCells0_5m ?? 0,
          meanFrameWorkMs: metrics.performanceMetrics?.meanFrameWorkMs ?? 0,
          maxFrameWorkMs: metrics.performanceMetrics?.maxFrameWorkMs ?? 0,
        });
      } catch {
        logScanPhase('scan_complete', { mode: 'ar', metricsAvailable: false });
      }
      speak(`${selectedRoom.name} AR room scan saved.`);
      router.back();
    } catch (error) {
      logScanPhase('scan_error', { mode: 'ar' });
      await deleteCapturedImage(savedPreview).catch(() => undefined);
      const message = error instanceof Error ? error.message : 'Use Capture Photo to save a fallback layout.';
      Alert.alert('AR scan did not finish', `${message}\n\nUse Capture Photo to save a fallback layout.`);
    } finally {
      setBusy(false);
    }
  }

  if (!permission) {
    return <View style={styles.center} />;
  }

  if (!permission.granted) {
    return (
      <View style={styles.permission}>
        <Text style={styles.permissionTitle}>Camera Permission</Text>
        <Text style={styles.permissionText}>
          Archangel needs the phone camera to save item photos and room layouts.
        </Text>
        {permission.canAskAgain
          ? <ActionButton label="Allow Camera" icon="photo-camera" onPress={requestPermission} />
          : <ActionButton label="Open app settings" icon="settings" onPress={() => { void Linking.openSettings(); }} />}
        <ActionButton label="Go back" icon="arrow-back" variant="secondary" onPress={() => router.back()} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <CameraView ref={cameraRef} style={styles.camera} facing="back" />
      <CameraBackButton onPress={() => router.back()} />
      <View style={styles.panel}>
        <Text style={styles.title}>{mode === 'item' ? 'Save an item photo' : 'Scan a room'}</Text>
        {mode === 'room' ? <Text style={styles.scanHelp}>For a room map, tap Start guided AR scan. In good light, sweep the floor and walls slowly, walk a few steps, then return near your start. Save unlocks when enough detail is captured.</Text> : null}
        {!rooms.length ? (
          <View style={styles.emptyRooms}>
            <Text style={styles.permissionText}>Add a room before saving item photos or room scans.</Text>
            <ActionButton label="Go to Rooms" icon="meeting-room" variant="secondary"
              onPress={() => router.replace('/(tabs)/rooms' as never)} />
          </View>
        ) : null}
        <View style={styles.roomChips}>
          {rooms.map((room) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Select ${room.name}`}
              key={room.id}
              onPress={() => setRoomId(room.id)}
              style={[styles.roomChip, selectedRoom?.id === room.id && styles.roomChipActive]}>
              <Text
                style={[
                  styles.roomChipText,
                  selectedRoom?.id === room.id && styles.roomChipTextActive,
                ]}>
                {room.name}
              </Text>
            </Pressable>
          ))}
        </View>
        {mode === 'item' ? (
          <TextInput
            accessibilityLabel="Item name"
            placeholder="Item name"
            placeholderTextColor={palette.mutedText}
            value={itemName}
            onChangeText={setItemName}
            style={styles.input}
          />
        ) : null}
        <TextInput
          accessibilityLabel={mode === 'item' ? 'Likely item location' : 'Room scan notes'}
          placeholder={mode === 'item' ? 'Likely location' : 'Room notes or hazards'}
          placeholderTextColor={palette.mutedText}
          value={hint}
          onChangeText={setHint}
          style={styles.input}
        />
        <View style={styles.actions}>
          {mode === 'room' ? (
            <ActionButton
              label="Start guided AR scan"
              icon="view-in-ar"
              variant="secondary"
              disabled={busy}
              onPress={startArScan}
              style={styles.action}
            />
          ) : null}
          <ActionButton
            label="Capture Photo"
            icon="photo-camera"
            disabled={busy || !selectedRoom}
            onPress={takePhoto}
            style={styles.action}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  camera: {
    flex: 1,
  },
  center: {
    flex: 1,
    backgroundColor: palette.background,
  },
  permission: {
    flex: 1,
    padding: 24,
    justifyContent: 'center',
    gap: 16,
    backgroundColor: palette.background,
  },
  permissionTitle: {
    color: palette.text,
    fontSize: 28,
    fontWeight: '900',
  },
  permissionText: {
    color: palette.text,
    fontSize: 16,
    lineHeight: 24,
  },
  panel: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 20,
    backgroundColor: palette.surface,
    borderRadius: 8,
    padding: 14,
    gap: 10,
  },
  emptyRooms: { gap: 10 },
  title: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '900',
  },
  scanHelp: { color: palette.mutedText, fontSize: 14, lineHeight: 20 },
  roomChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  roomChip: {
    minHeight: 42,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roomChipActive: {
    borderColor: palette.primary,
    backgroundColor: palette.surfaceMuted,
  },
  roomChipText: {
    color: palette.text,
    fontSize: 14,
    fontWeight: '700',
  },
  roomChipTextActive: {
    color: palette.primary,
  },
  input: {
    minHeight: 48,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    color: palette.text,
    fontSize: 16,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
  },
  action: {
    flex: 1,
    minWidth: 140,
  },
});
