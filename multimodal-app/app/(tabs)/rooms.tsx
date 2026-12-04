import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { EmptyState } from '@/components/archangel/EmptyState';
import { RoomCard } from '@/components/archangel/RoomCard';
import { ScanCard } from '@/components/archangel/ScanCard';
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
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [nextRooms, nextScans] = await Promise.all([getRooms(), getRoomScans()]);
      setRooms(nextRooms);
      setScans(nextScans);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load rooms.');
    }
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

    try {
      await addRoom({ name, description });
      setName('');
      setDescription('');
      void load();
    } catch (cause) {
      Alert.alert('Could not save room', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  return (
    <Screen title="Rooms" subtitle="Open a room or scan to see what you saved.">
      {error ? <Text accessibilityLiveRegion="assertive" style={styles.error}>{error}</Text> : null}
      <Text style={styles.sectionTitle}>Saved Rooms</Text>
      {rooms.length ? (
        <View style={styles.list}>
          {rooms.map((room) => <RoomCard key={room.id} room={room}
            onPress={() => router.push({ pathname: '/room-view', params: { roomId: room.id } })} />)}
        </View>
      ) : <EmptyState icon="meeting-room" title="No rooms" message="Add a room to begin saving layouts." />}

      <Text style={styles.sectionTitle}>Saved Scans</Text>
      {scans.length ? <View style={styles.list}>
        {scans.map((scan) => <ScanCard key={scan.id} scan={scan}
          roomName={rooms.find((room) => room.id === scan.roomId)?.name}
          onPress={() => router.push({ pathname: '/scan-view', params: { scanId: scan.id } })} />)}
      </View> : <EmptyState icon="center-focus-strong" title="No scans yet"
        message="Open a room and capture a scan from the phone camera." />}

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
          style={[styles.input, styles.descriptionInput]}
          multiline
          textAlignVertical="top"
        />
        <ActionButton label="Save Room" icon="save" onPress={saveRoom} />
      </View>

    </Screen>
  );
}

const styles = StyleSheet.create({
  error: { color: '#9D2330', fontSize: 16 },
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
  descriptionInput: { minHeight: 86, paddingVertical: 12 },
  sectionTitle: {
    color: palette.text,
    fontSize: 21,
    fontWeight: '900',
  },
  list: {
    gap: 10,
  },
});
