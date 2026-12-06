import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Room } from '@/lib/types';

import { palette } from './theme';

type Props = {
  room: Room;
  onPress?: () => void;
};

export function RoomCard({ room, onPress }: Props) {
  const scanLabel = room.lastScannedAt
    ? new Date(room.lastScannedAt).toLocaleDateString()
    : 'Not scanned yet';

  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${room.name}, ${room.itemCount} saved items`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && onPress && styles.pressed]}>
      <View style={styles.iconWrap}>
        <MaterialIcons name="meeting-room" color={palette.primary} size={26} />
      </View>
      <View style={styles.body}>
        <Text style={styles.name}>{room.name}</Text>
        <Text style={styles.description} numberOfLines={2}>
          {room.description || 'No room notes yet.'}
        </Text>
        <Text style={styles.meta}>{room.itemCount} items saved - {scanLabel}</Text>
      </View>
      <MaterialIcons name="chevron-right" color={palette.mutedText} size={26} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderRadius: 8,
    borderWidth: 1,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  pressed: {
    opacity: 0.78,
  },
  iconWrap: {
    width: 50,
    height: 50,
    borderRadius: 8,
    backgroundColor: palette.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    color: palette.text,
    fontSize: 18,
    fontWeight: '800',
  },
  description: {
    color: palette.text,
    fontSize: 14,
    marginTop: 4,
  },
  meta: {
    color: palette.mutedText,
    fontSize: 13,
    marginTop: 6,
  },
});
