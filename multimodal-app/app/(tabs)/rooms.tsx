import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { EmptyState } from '@/components/archangel/EmptyState';
import { RoomCard } from '@/components/archangel/RoomCard';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { addRoom, getRoomScans, getRooms } from '@/lib/database';
import type { Room, RoomScan } from '@/lib/types';

export default function RoomsScreen() {
  const router = useRouter();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [scans, setScans] = useState<RoomScan[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const load = useCallback(async () => {
    const [nextRooms, nextScans] = await Promise.all([getRooms(), getRoomScans()]);
    setRooms(nextRooms);
    setScans(nextScans);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function saveRoom() {
    if (!name.trim()) {
      Alert.alert('Room name required', 'Add a room name before saving.');
      return;
    }

    await addRoom({ name, description });
    setName('');
    setDescription('');
    load();
  }

  return (
    <Screen title="Rooms" subtitle="Track room layouts, scan history, and known item zones.">
      <View style={styles.form}>
        <Text style={styles.formTitle}>Add Room</Text>
        <TextInput
          accessibilityLabel="Room name"
          placeholder="Room name"
          placeholderTextColor={palette.mutedText}
          value={name}
          onChangeText={setName}
          style={styles.input}
        />
        <TextInput
          accessibilityLabel="Room description"
          placeholder="Key landmarks, for example bed, desk, wardrobe"
          placeholderTextColor={palette.mutedText}
          value={description}
          onChangeText={setDescription}
          style={styles.input}
        />
        <ActionButton label="Save Room" icon="save" onPress={saveRoom} />
      </View>

      <Text style={styles.sectionTitle}>Saved Rooms</Text>
      {rooms.length ? (
        <View style={styles.list}>
          {rooms.map((room) => (
            <RoomCard
            key={room.id}
            room={room}
              onPress={() =>
                router.push({
                  pathname: '/scan',
                  params: { mode: 'room', roomId: room.id },
                } as never)
              }
            />
          ))}
        </View>
      ) : (
        <EmptyState icon="meeting-room" title="No rooms" message="Add a room to begin saving layouts." />
      )}

      <Text style={styles.sectionTitle}>Recent Scans</Text>
      {scans.length ? (
        <View style={styles.list}>
          {scans.map((scan) => (
            <View key={scan.id} style={styles.scanCard}>
              <Text style={styles.scanTitle}>{scan.mode.toUpperCase()} scan</Text>
              <Text style={styles.scanMeta}>{new Date(scan.createdAt).toLocaleString()}</Text>
              <Text style={styles.scanNotes}>{scan.notes || 'Room scan saved.'}</Text>
            </View>
          ))}
        </View>
      ) : (
        <EmptyState
          icon="center-focus-strong"
          title="No scans yet"
          message="Open a room and capture a scan from the phone camera."
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 14,
    gap: 10,
  },
  formTitle: {
    color: palette.text,
    fontSize: 18,
    fontWeight: '900',
  },
  input: {
    minHeight: 50,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    color: palette.text,
    fontSize: 16,
    backgroundColor: '#FFFFFF',
  },
  sectionTitle: {
    color: palette.text,
    fontSize: 21,
    fontWeight: '900',
  },
  list: {
    gap: 10,
  },
  scanCard: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 14,
    gap: 4,
  },
  scanTitle: {
    color: palette.text,
    fontSize: 16,
    fontWeight: '900',
  },
  scanMeta: {
    color: palette.mutedText,
    fontSize: 13,
  },
  scanNotes: {
    color: palette.text,
    fontSize: 14,
  },
});
