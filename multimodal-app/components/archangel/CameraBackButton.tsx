import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { palette } from './theme';

export function CameraBackButton({ onPress }: { onPress: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={onPress}
      style={[styles.button, { top: insets.top + 10 }]}>
      <MaterialIcons name="arrow-back" color={palette.text} size={24} />
      <Text style={styles.label}>Back</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { position: 'absolute', left: 16, minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 12, borderRadius: 12, backgroundColor: palette.surface },
  label: { color: palette.text, fontSize: 16, fontWeight: '700' },
});
