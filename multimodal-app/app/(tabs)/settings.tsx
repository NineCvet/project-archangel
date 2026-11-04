import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/archangel/EmptyState';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { getActiveUser } from '@/lib/database';
import { getRoomScanCapabilities } from '@/lib/roomScan';
import type { RoomScanCapabilities, UserProfile } from '@/lib/types';

export default function SettingsScreen() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [capabilities, setCapabilities] = useState<RoomScanCapabilities | null>(null);

  useEffect(() => {
    getActiveUser().then(setUser);
    getRoomScanCapabilities().then(setCapabilities);
  }, []);

  return (
    <Screen title="Settings" subtitle="Local profile, privacy, permissions, and build status.">
      <View style={styles.card}>
        <Text style={styles.title}>Active Profile</Text>
        <Text style={styles.value}>{user?.name ?? 'Loading'}</Text>
        <Text style={styles.detail}>Profiles are local to this device. No cloud account is used.</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Privacy</Text>
        <Text style={styles.detail}>
          Item memories, room scans, and photos are saved in local SQLite and app document storage.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Room Scan Capability</Text>
        <Text style={styles.value}>
          {capabilities?.arAvailable ? 'ARCore ready' : 'Photo fallback active'}
        </Text>
        <Text style={styles.detail}>{capabilities?.reason ?? 'Checking device capability...'}</Text>
      </View>

      <EmptyState
        icon="construction"
        title="AR scan status"
        message="The app includes an Android ARCore scanner for estimated layouts. Unsupported devices and failed scans keep the photo fallback."
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderRadius: 8,
    borderWidth: 1,
    padding: 16,
    gap: 6,
  },
  title: {
    color: palette.mutedText,
    fontSize: 14,
    fontWeight: '800',
  },
  value: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '900',
  },
  detail: {
    color: palette.text,
    fontSize: 15,
    lineHeight: 22,
  },
});
