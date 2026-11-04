import { CameraView, useCameraPermissions } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { palette } from '@/components/archangel/theme';
import { addMemoryItem, getRooms, saveRoomScan } from '@/lib/database';
import { saveCapturedImage } from '@/lib/fileStorage';
import { createFallbackLayout, getRoomScanCapabilities, startNativeRoomScan } from '@/lib/roomScan';
import { speak } from '@/lib/speech';
import type { Room } from '@/lib/types';

type Mode = 'item' | 'room';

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
    });
  }, []);

  async function takePhoto() {
    if (!cameraRef.current || !selectedRoom) {
      return;
    }

    setBusy(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.7, shutterSound: true });
      if (mode === 'item') {
        if (!itemName.trim()) {
          Alert.alert('Item name required', 'Add the item name before saving its image.');
          return;
        }

        const imageUri = await saveCapturedImage(photo.uri, 'items');
        await addMemoryItem({
          name: itemName,
          roomId: selectedRoom.id,
          likelyZone: hint,
          notes: 'Saved from camera scan.',
          imageUri,
        });
        speak(`${itemName} memory saved.`);
        router.back();
        return;
      }

      const previewUri = await saveCapturedImage(photo.uri, 'rooms');
      await saveRoomScan({
        roomId: selectedRoom.id,
        mode: 'photo',
        status: 'fallback',
        previewUri,
        layoutJson: createFallbackLayout(selectedRoom.name, previewUri),
        notes: hint || 'Photo-based room layout saved.',
      });
      speak(`${selectedRoom.name} room scan saved.`);
      router.back();
    } finally {
      setBusy(false);
    }
  }

  async function startArScan() {
    if (!selectedRoom) {
      return;
    }

    const capabilities = await getRoomScanCapabilities();
    if (!capabilities.arAvailable) {
      Alert.alert('AR scan unavailable', `${capabilities.reason}\n\nUse Capture Photo to save a fallback layout.`);
      return;
    }

    setBusy(true);
    try {
      const result = await startNativeRoomScan(selectedRoom.id);
      await saveRoomScan({
        roomId: selectedRoom.id,
        mode: 'ar',
        status: 'saved',
        previewUri: result.previewUri ?? null,
        layoutJson: result.layoutJson,
        notes: hint || 'ARCore room layout saved.',
      });
      speak(`${selectedRoom.name} AR room scan saved.`);
      router.back();
    } catch (error) {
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
        <ActionButton label="Allow Camera" icon="photo-camera" onPress={requestPermission} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <CameraView ref={cameraRef} style={styles.camera} facing="back" />
      <View style={styles.panel}>
        <Text style={styles.title}>{mode === 'item' ? 'Scan Item' : 'Scan Room'}</Text>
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
              label="Try AR"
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
  title: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '900',
  },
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
