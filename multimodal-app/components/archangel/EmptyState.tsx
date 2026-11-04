import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { StyleSheet, Text, View } from 'react-native';

import { palette } from './theme';

type Props = {
  title: string;
  message: string;
  icon?: keyof typeof MaterialIcons.glyphMap;
};

export function EmptyState({ title, message, icon = 'inbox' }: Props) {
  return (
    <View style={styles.wrap}>
      <MaterialIcons name={icon} color={palette.mutedText} size={30} />
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.message}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: palette.surface,
    borderRadius: 8,
    borderColor: palette.border,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: palette.text,
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  message: {
    color: palette.mutedText,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
});
