import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import type { PhotoRegion } from '@/lib/photoMatch';
import { palette } from './theme';

type Point = { x: number; y: number };

export function PhotoMarkSelection({ uri, onSelect }: { uri: string; onSelect: (box: PhotoRegion) => void }) {
  const [aspectRatio, setAspectRatio] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [first, setFirst] = useState<Point | null>(null);
  useEffect(() => {
    let mounted = true;
    void Image.getSize(uri).then(({ width, height }) => {
      if (mounted && width && height) setAspectRatio(width / height);
    }).catch(() => { if (mounted) setAspectRatio(-1); });
    return () => { mounted = false; };
  }, [uri]);

  function select(point: Point) {
    if (!first) { setFirst(point); return; }
    const width = Math.abs(first.x - point.x), height = Math.abs(first.y - point.y);
    if (width < 0.015 || height < 0.015) { setFirst(point); return; }
    onSelect({ x: Math.min(first.x, point.x), y: Math.min(first.y, point.y), width, height });
  }

  return (
    <View>
      <Text style={styles.hint}>{aspectRatio < 0 ? 'Could not open this saved photo.' : first
        ? 'Tap the opposite corner of the mark.' : 'Tap one corner of the printed mark on your saved photo.'}</Text>
      {aspectRatio > 0 ? (
        <Pressable accessibilityLabel="Select two opposite corners of the mark" style={[styles.preview, { aspectRatio }]}
          onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}
          onPress={({ nativeEvent: { locationX, locationY } }) => {
            if (!size.width || !size.height) return;
            select({ x: Math.max(0, Math.min(1, locationX / size.width)), y: Math.max(0, Math.min(1, locationY / size.height)) });
          }}>
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" />
            {first ? <View style={[styles.corner, { left: first.x * size.width - 5, top: first.y * size.height - 5 }]} /> : null}
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hint: { color: palette.text, fontSize: 16, marginBottom: 8 },
  preview: { width: '100%', overflow: 'hidden', borderRadius: 8 },
  corner: { width: 10, height: 10, position: 'absolute', borderRadius: 5, backgroundColor: '#FFCA64' },
});
