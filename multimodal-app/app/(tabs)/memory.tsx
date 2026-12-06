import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { EmptyState } from '@/components/archangel/EmptyState';
import { MemoryItemCard } from '@/components/archangel/MemoryItemCard';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { addMemoryItem, deleteMemoryItem, getMemoryItems, getRooms, markItemLookedFor } from '@/lib/database';
import { speak } from '@/lib/speech';
import type { MemoryItem, Room } from '@/lib/types';

export default function MemoryScreen() {
  const router = useRouter();
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [name, setName] = useState('');
  const [likelyZone, setLikelyZone] = useState('');
  const [roomId, setRoomId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const roomNames = useMemo(() => {
    const map = new Map<string, string>();
    rooms.forEach((room) => map.set(room.id, room.name));
    return map;
  }, [rooms]);

  const load = useCallback(async () => {
    try {
      const [nextItems, nextRooms] = await Promise.all([getMemoryItems(), getRooms()]);
      setItems(nextItems);
      setRooms(nextRooms);
      setRoomId((current) => current ?? nextRooms[0]?.id ?? null);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load saved items.');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function addManualMemory() {
    if (!name.trim()) {
      Alert.alert('Name required', 'Add the item name before saving.');
      return;
    }

    try {
      await addMemoryItem({
        name,
        roomId,
        likelyZone,
        notes: 'Saved manually from Memory.',
      });
      setName('');
      setLikelyZone('');
      await load();
      speak('Item memory saved.');
    } catch (cause) {
      Alert.alert('Could not save item', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  async function findItem(item: MemoryItem) {
    try {
      await markItemLookedFor(item.id);
      const room = item.roomId ? roomNames.get(item.roomId) : 'an unknown room';
      speak(`Saved memory: ${item.name} is usually in ${room}. ${item.likelyZone || item.notes}`);
      void load();
    } catch (cause) {
      Alert.alert('Could not load hint', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  function confirmDelete(item: MemoryItem) {
    Alert.alert('Delete saved item?', `Remove ${item.name} and its saved photo from this device?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void deleteItem(item); } },
    ]);
  }

  async function deleteItem(item: MemoryItem) {
    try {
      await deleteMemoryItem(item.id);
      await load();
      speak(`${item.name} memory deleted.`);
    } catch (error) {
      Alert.alert('Could not delete item', error instanceof Error ? error.message : 'Please try again.');
    }
  }

  return (
    <Screen title="Memory" subtitle="Save frequently searched items, photos, and likely zones.">
      {error ? <Text accessibilityLiveRegion="assertive" style={styles.error}>{error}</Text> : null}
      <View style={styles.form}>
        <Text style={styles.formTitle}>Quick Save</Text>
        <TextInput
          accessibilityLabel="Item name"
          placeholder="Item name"
          placeholderTextColor={palette.mutedText}
          value={name}
          onChangeText={setName}
          style={styles.input}
        />
        <TextInput
          accessibilityLabel="Likely location"
          placeholder="Likely location, for example desk or door hook"
          placeholderTextColor={palette.mutedText}
          value={likelyZone}
          onChangeText={setLikelyZone}
          style={styles.input}
        />
        <View style={styles.roomChips}>
          {rooms.map((room) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Select ${room.name}`}
              key={room.id}
              onPress={() => setRoomId(room.id)}
              style={[styles.roomChip, roomId === room.id && styles.roomChipActive]}>
              <Text style={[styles.roomChipText, roomId === room.id && styles.roomChipTextActive]}>
                {room.name}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.formActions}>
          <ActionButton label="Save" icon="save" onPress={addManualMemory} style={styles.flex} />
          <ActionButton
            label="Save item photo"
            icon="photo-camera"
            variant="secondary"
            onPress={() => router.push({ pathname: '/scan', params: { mode: 'item' } } as never)}
            style={styles.flex}
          />
        </View>
      </View>

      <Text style={styles.sectionTitle}>Saved Items</Text>
      {items.length ? (
        <View style={styles.list}>
          {items.map((item) => (
            <View key={item.id} style={styles.savedItem}>
              <MemoryItemCard
                item={item}
                roomName={item.roomId ? roomNames.get(item.roomId) : undefined}
                onPress={() => findItem(item)}
              />
              <ActionButton label={`Delete ${item.name}`} icon="delete-outline" variant="quiet"
                onPress={() => confirmDelete(item)} />
            </View>
          ))}
        </View>
      ) : (
        <EmptyState
          icon="inventory-2"
          title="No saved items"
          message="Save a memory manually or capture an item photo."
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
  roomChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  roomChip: {
    minHeight: 44,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.surface,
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
  formActions: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
  },
  flex: {
    flex: 1,
    minWidth: 140,
  },
  sectionTitle: {
    color: palette.text,
    fontSize: 21,
    fontWeight: '900',
  },
  list: {
    gap: 10,
  },
  savedItem: {
    gap: 4,
  },
  error: { color: '#9D2330', fontSize: 16 },
});
