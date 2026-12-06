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
  const [error, setError] = useState('');

  const roomNames = useMemo(() => {
    const map = new Map<string, string>();
    summary?.rooms.forEach((room) => map.set(room.id, room.name));
    return map;
  }, [summary?.rooms]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await getSummary());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load the local dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function handleFindItem(itemId: string, name: string, hint: string) {
    try {
      await markItemLookedFor(itemId);
      speak(`Looking for ${name}. ${hint || 'Check the saved room and likely zone.'}`);
      Alert.alert('Saved location hint', `Looking for ${name}.\n\n${hint || 'Check the saved room and likely zone.'}\n\nThis is a memory, not a current detection.`);
      void load();
    } catch (cause) {
      Alert.alert('Could not load hint', cause instanceof Error ? cause.message : 'Please try again.');
    }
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
      subtitle="Speak naturally to find saved items, review rooms, or start a scan.">
      {error ? <Text accessibilityLiveRegion="assertive" style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <ActionButton
          label="Talk to Archangel"
          icon="record-voice-over"
          onPress={() => router.push('/assistant')}
          style={styles.primaryAction}
        />
        <Text style={styles.actionHelp}>Start here. Ask a question, hear the reply, and speak again.</Text>
        <ActionButton
          label="Find an item with camera"
          icon="center-focus-strong"
          variant="secondary"
          onPress={() => router.push('/find')}
        />
        <ActionButton label="View rooms and scans" icon="meeting-room" variant="secondary"
          onPress={() => router.push('/(tabs)/rooms')} />
        <ActionButton label="Test Lab: compare app versions" icon="science" variant="secondary"
          onPress={() => router.push('/test-lab')} />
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
          message="Use Memory to save a photo, room, and likely location."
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
              router.push({ pathname: '/room-view', params: { roomId: room.id } })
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
  actionHelp: { color: palette.mutedText, fontSize: 15, lineHeight: 22 },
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
  error: { color: '#9D2330', fontSize: 16 },
});
