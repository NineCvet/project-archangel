import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { EmptyState } from '@/components/archangel/EmptyState';
import { MemoryItemCard } from '@/components/archangel/MemoryItemCard';
import { RoomCard } from '@/components/archangel/RoomCard';
import { Screen } from '@/components/archangel/Screen';
import { StatusCard } from '@/components/archangel/StatusCard';
import { palette } from '@/components/archangel/theme';
import { getSummary, markItemLookedFor } from '@/lib/database';
import { speak } from '@/lib/speech';
import type { AppSummary } from '@/lib/types';

export default function HomeScreen() {
  const router = useRouter();
  const [summary, setSummary] = useState<AppSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const roomNames = useMemo(() => {
    const map = new Map<string, string>();
    summary?.rooms.forEach((room) => map.set(room.id, room.name));
    return map;
  }, [summary?.rooms]);

  const load = useCallback(async () => {
    setLoading(true);
    setSummary(await getSummary());
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function handleFindItem(itemId: string, name: string, hint: string) {
    await markItemLookedFor(itemId);
    speak(`Looking for ${name}. ${hint || 'Check the saved room and likely zone.'}`);
    Alert.alert('Voice guidance', `Looking for ${name}.\n\n${hint || 'Check the saved room and likely zone.'}`);
    load();
  }

  if (loading && !summary) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={palette.primary} size="large" />
      </View>
    );
  }

  return (
    <Screen
      title="Archangel"
      subtitle={`Active profile: ${summary?.activeUser.name ?? 'Loading'} - local memory only`}>
      <View style={styles.actions}>
        <ActionButton
          label="Find Item"
          icon="record-voice-over"
          onPress={() => router.push('/(tabs)/memory' as never)}
          style={styles.primaryAction}
        />
        <ActionButton
          label="Scan Room"
          icon="center-focus-strong"
          variant="secondary"
          onPress={() => router.push({ pathname: '/scan', params: { mode: 'room' } } as never)}
        />
      </View>

      <View style={styles.stats}>
        <StatusCard
          title="Saved items"
          value={`${summary?.frequentItems.length ?? 0}`}
          detail="Frequent memories"
          icon="inventory-2"
        />
        <StatusCard
          title="Rooms"
          value={`${summary?.rooms.length ?? 0}`}
          detail="Local layouts"
          icon="meeting-room"
        />
      </View>

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Frequent Items</Text>
        <Text style={styles.sectionHint}>Tap one to speak the saved search hint.</Text>
      </View>

      {summary?.frequentItems.length ? (
        <View style={styles.list}>
          {summary.frequentItems.map((item) => (
            <MemoryItemCard
              key={item.id}
              item={item}
              roomName={item.roomId ? roomNames.get(item.roomId) : undefined}
              onPress={() => handleFindItem(item.id, item.name, item.likelyZone || item.notes)}
            />
          ))}
        </View>
      ) : (
        <EmptyState
          icon="inventory-2"
          title="No item memories yet"
          message="Use Scan Item to save a photo, room, and likely location."
        />
      )}

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Rooms</Text>
        <Text style={styles.sectionHint}>Saved room notes and scans.</Text>
      </View>

      <View style={styles.list}>
        {summary?.rooms.slice(0, 3).map((room) => (
          <RoomCard
            key={room.id}
            room={room}
            onPress={() =>
              router.push({ pathname: '/scan', params: { mode: 'room', roomId: room.id } } as never)
            }
          />
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.background,
  },
  actions: {
    gap: 12,
  },
  primaryAction: {
    minHeight: 72,
  },
  stats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  sectionHeader: {
    gap: 4,
  },
  sectionTitle: {
    color: palette.text,
    fontSize: 21,
    fontWeight: '900',
  },
  sectionHint: {
    color: palette.mutedText,
    fontSize: 14,
  },
  list: {
    gap: 10,
  },
});
