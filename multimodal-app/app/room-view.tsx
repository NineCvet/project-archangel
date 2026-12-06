import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { EmptyState } from '@/components/archangel/EmptyState';
import { ScanCard } from '@/components/archangel/ScanCard';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { getMemoryItems, getRoomScans, getRooms } from '@/lib/database';
import type { MemoryItem, Room, RoomScan } from '@/lib/types';

export default function RoomViewScreen() {
  const router = useRouter();
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  const [room, setRoom] = useState<Room | null>(null);
  const [scans, setScans] = useState<RoomScan[]>([]);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [error, setError] = useState('');

  useFocusEffect(useCallback(() => {
    let active = true;
    Promise.all([getRooms(), getRoomScans(), getMemoryItems()]).then(([rooms, allScans, allItems]) => {
      if (!active) return;
      setRoom(rooms.find((entry) => entry.id === roomId) ?? null);
      setScans(allScans.filter((entry) => entry.roomId === roomId));
      setItems(allItems.filter((entry) => entry.roomId === roomId));
      setError('');
    }).catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : 'Could not load room.'); });
    return () => { active = false; };
  }, [roomId]));

  return <Screen title={room?.name || 'Room'} subtitle={room?.description || 'Saved room and scans'} onBack={() => router.back()}>
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {!error && !room ? <EmptyState icon="meeting-room" title="Room unavailable" message="This room may have been removed." /> : null}
    {room ? <>
      <ActionButton label="Scan this room" icon="center-focus-strong"
        onPress={() => router.push({ pathname: '/scan', params: { mode: 'room', roomId: room.id } })} />
      <Text style={styles.heading}>Scans ({scans.length})</Text>
      {scans.length ? <View style={styles.list}>{scans.map((scan) => <ScanCard key={scan.id} scan={scan}
        onPress={() => router.push({ pathname: '/scan-view', params: { scanId: scan.id } })} />)}</View> :
        <EmptyState icon="photo-camera" title="No scans yet" message="Scan this room to save a photo or AR layout." />}
      <Text style={styles.heading}>Saved items ({items.length})</Text>
      {items.length ? <View style={styles.list}>{items.map((item) => <View key={item.id} style={styles.item}>
        {item.imageUri ? <Image source={{ uri: item.imageUri }} style={styles.itemImage} /> : null}
        <View style={styles.itemBody}><Text style={styles.itemTitle}>{item.name}</Text>
          {item.likelyZone ? <Text style={styles.itemMeta}>{item.likelyZone}</Text> : null}
          {item.notes ? <Text style={styles.itemMeta}>{item.notes}</Text> : null}</View>
      </View>)}</View> : <EmptyState icon="inventory-2" title="No saved items" message="Save an item in Memory and assign it to this room." />}
    </> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  error: { color: '#9D2330', fontSize: 16 },
  heading: { color: palette.text, fontSize: 21, fontWeight: '800', marginTop: 4 },
  list: { gap: 10 },
  item: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1,
    borderRadius: 14, padding: 12, flexDirection: 'row', gap: 12 },
  itemImage: { width: 72, height: 72, borderRadius: 10 },
  itemBody: { flex: 1, gap: 4 },
  itemTitle: { color: palette.text, fontSize: 17, fontWeight: '800' },
  itemMeta: { color: palette.mutedText, fontSize: 14 },
});
