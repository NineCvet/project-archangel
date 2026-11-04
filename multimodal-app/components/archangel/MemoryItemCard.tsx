import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import type { MemoryItem } from '@/lib/types';

import { palette } from './theme';

type Props = {
  item: MemoryItem;
  roomName?: string;
  onPress?: () => void;
};

export function MemoryItemCard({ item, roomName, onPress }: Props) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`Find ${item.name}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && onPress && styles.pressed]}>
      <View style={styles.thumb}>
        {item.imageUri ? (
          <Image source={{ uri: item.imageUri }} style={styles.image} />
        ) : (
          <MaterialIcons name="inventory-2" color={palette.primary} size={26} />
        )}
      </View>
      <View style={styles.body}>
        <Text style={styles.name}>{item.name}</Text>
        <Text style={styles.meta}>{roomName || 'No room set'}</Text>
        <Text style={styles.zone} numberOfLines={2}>
          {item.likelyZone || item.notes || 'No saved location hint yet.'}
        </Text>
      </View>
      <View style={styles.count}>
        <Text style={styles.countText}>{item.lookupCount}</Text>
        <Text style={styles.countLabel}>looks</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderRadius: 8,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  pressed: {
    opacity: 0.78,
  },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: 8,
    backgroundColor: palette.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  body: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    color: palette.text,
    fontSize: 17,
    fontWeight: '800',
  },
  meta: {
    color: palette.mutedText,
    fontSize: 13,
    marginTop: 2,
  },
  zone: {
    color: palette.text,
    fontSize: 14,
    marginTop: 4,
  },
  count: {
    alignItems: 'center',
    minWidth: 44,
  },
  countText: {
    color: palette.primary,
    fontSize: 19,
    fontWeight: '800',
  },
  countLabel: {
    color: palette.mutedText,
    fontSize: 11,
  },
});
