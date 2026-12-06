import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import type { RoomScan } from '@/lib/types';
import { palette } from './theme';

export function ScanCard({ scan, roomName, onPress }: { scan: RoomScan; roomName?: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`View ${scan.mode === 'ar' ? 'AR' : 'photo'} scan of ${roomName || 'room'}`}
      onPress={onPress} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      {scan.previewUri ? <Image source={{ uri: scan.previewUri }} style={styles.preview} /> :
        <View style={styles.previewIcon}><MaterialIcons name={scan.mode === 'ar' ? 'view-in-ar' : 'photo'} size={30} color={palette.primary} /></View>}
      <View style={styles.body}>
        <Text style={styles.title}>{scan.mode === 'ar' ? 'AR scan' : 'Photo scan'}</Text>
        <Text style={styles.meta}>{[roomName, new Date(scan.createdAt).toLocaleString()].filter(Boolean).join(' · ')}</Text>
        {scan.notes ? <Text style={styles.notes} numberOfLines={2}>{scan.notes}</Text> : null}
      </View>
      <MaterialIcons name="chevron-right" color={palette.mutedText} size={24} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 14,
    padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  pressed: { opacity: 0.76 },
  preview: { width: 72, height: 72, borderRadius: 10 },
  previewIcon: { width: 72, height: 72, borderRadius: 10, backgroundColor: palette.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0, gap: 3 },
  title: { color: palette.text, fontSize: 16, fontWeight: '800' },
  meta: { color: palette.mutedText, fontSize: 12 },
  notes: { color: palette.text, fontSize: 14 },
});
