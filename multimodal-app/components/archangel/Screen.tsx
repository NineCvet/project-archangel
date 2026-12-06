import { PropsWithChildren, useRef } from 'react';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { palette } from './theme';

type Props = PropsWithChildren<{
  title: string;
  subtitle?: string;
  onBack?: () => void;
  followContent?: boolean;
}>;

export function Screen({ title, subtitle, onBack, followContent, children }: Props) {
  const scrollRef = useRef<ScrollView>(null);
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView ref={scrollRef} contentContainerStyle={styles.content}
        onContentSizeChange={followContent ? () => scrollRef.current?.scrollToEnd({ animated: true }) : undefined}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={onBack} style={styles.back}>
            <MaterialIcons name="arrow-back" size={24} color={palette.primary} />
            <Text style={styles.backText}>Back</Text>
          </Pressable>
        ) : null}
        <View style={styles.header}>
          <Text style={styles.title}>{title}</Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: palette.background,
  },
  content: {
    padding: 16,
    paddingBottom: 112,
    gap: 16,
  },
  header: {
    gap: 6,
  },
  back: { alignSelf: 'flex-start', minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 12 },
  backText: { color: palette.primary, fontSize: 16, fontWeight: '700' },
  title: {
    color: palette.text,
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '900',
  },
  subtitle: {
    color: palette.mutedText,
    fontSize: 16,
    lineHeight: 22,
  },
});
