import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { StyleSheet, Text, View } from 'react-native';

import { palette } from './theme';

type Props = {
  title: string;
  value: string;
  detail: string;
  icon: keyof typeof MaterialIcons.glyphMap;
};

export function StatusCard({ title, value, detail, icon }: Props) {
  return (
    <View style={styles.card}>
      <View style={styles.iconWrap}>
        <MaterialIcons name={icon} color={palette.primary} size={22} />
      </View>
      <View style={styles.content}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.value}>{value}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: palette.surface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: palette.border,
    padding: 14,
    flexDirection: 'row',
    gap: 12,
    flex: 1,
    minWidth: 150,
  },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.surfaceMuted,
  },
  content: {
    flex: 1,
  },
  title: {
    color: palette.mutedText,
    fontSize: 13,
    fontWeight: '700',
  },
  value: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '800',
    marginTop: 2,
  },
  detail: {
    color: palette.mutedText,
    fontSize: 13,
    marginTop: 2,
  },
});
