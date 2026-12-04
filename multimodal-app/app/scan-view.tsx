import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/archangel/EmptyState';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { getRoomScanById, getRooms } from '@/lib/database';
import type { RoomScan } from '@/lib/types';

type Plane = { type: string; centerMeters: number[]; extentXMeters: number; extentZMeters: number };
type Layout = { planes?: Plane[]; cameraPath?: number[][]; pointCloudWorld?: number[][];
  depthMode?: 'raw' | 'automatic' | 'none';
  depthMetrics?: { keyframes?: number; sampledPixels?: number; validDepthPixels?: number;
    confidentPixels?: number; savedPoints?: number; confidenceThreshold?: number };
  trackingMetrics?: { trackingFrames?: number; trackingLostFrames?: number;
    trackingLossEvents?: number; coverageCells0_5m?: number };
  performanceMetrics?: { meanFrameWorkMs?: number; maxFrameWorkMs?: number;
    meanDepthWorkMs?: number; maxDepthWorkMs?: number };
  summary?: {
  horizontalPlanes?: number; verticalPlanes?: number; averageDepthMeters?: number | null;
} };

function parseLayout(value: string): Layout | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed as Layout : null;
  } catch { return null; }
}

function ArSketch({ layout }: { layout: Layout }) {
  const planes = Array.isArray(layout.planes) ? layout.planes.filter((plane) =>
    Array.isArray(plane.centerMeters) && plane.centerMeters.length >= 3 &&
    Number.isFinite(plane.centerMeters[0]) && Number.isFinite(plane.centerMeters[2]) &&
    Number.isFinite(plane.extentXMeters) && Number.isFinite(plane.extentZMeters)) : [];
  const path = Array.isArray(layout.cameraPath) ? layout.cameraPath.filter((point) =>
    Array.isArray(point) && point.length >= 3 && Number.isFinite(point[0]) && Number.isFinite(point[2])) : [];
  const cloud = Array.isArray(layout.pointCloudWorld) ? layout.pointCloudWorld.filter((point) =>
    Array.isArray(point) && point.length >= 4 && Number.isFinite(point[0]) &&
    Number.isFinite(point[2]) && Number.isFinite(point[3])) : [];
  const sampledCloud = cloud.filter((_, index) => index % Math.max(1, Math.ceil(cloud.length / 400)) === 0);
  const xValues = [...planes.map((plane) => plane.centerMeters[0]), ...path.map((point) => point[0]),
    ...cloud.map((point) => point[0])];
  const zValues = [...planes.map((plane) => plane.centerMeters[2]), ...path.map((point) => point[2]),
    ...cloud.map((point) => point[2])];
  if (!xValues.length) return <EmptyState icon="view-in-ar" title="No surface sketch" message="This AR scan did not capture enough geometry to draw a room sketch." />;
  const minX = Math.min(...xValues), maxX = Math.max(...xValues), minZ = Math.min(...zValues), maxZ = Math.max(...zValues);
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const scale = 220 / span;
  const position = (x: number, z: number) => ({ left: 24 + (x - minX) * scale, top: 24 + (z - minZ) * scale });
  return <View accessible accessibilityLabel="Estimated top down AR surface sketch" style={styles.sketch}>
    {planes.map((plane, index) => {
      const center = position(plane.centerMeters[0], plane.centerMeters[2]);
      const horizontal = plane.type.includes('HORIZONTAL');
      const width = Math.max(10, Math.min(220, Math.abs(plane.extentXMeters) * scale));
      const height = horizontal ? Math.max(10, Math.min(220, Math.abs(plane.extentZMeters) * scale)) : 8;
      return <View key={index} style={[styles.plane, !horizontal && styles.wall,
        { left: center.left - width / 2, top: center.top - height / 2, width, height }]} />;
    })}
    {sampledCloud.map((point, index) => <View key={`depth-${index}`} style={[styles.depthPoint,
      { left: position(point[0], point[2]).left - 2, top: position(point[0], point[2]).top - 2 }]} />)}
    {path.map((point, index) => <View key={`path-${index}`} style={[styles.pathPoint,
      { left: position(point[0], point[2]).left - 3, top: position(point[0], point[2]).top - 3 }]} />)}
  </View>;
}

export default function ScanViewScreen() {
  const router = useRouter();
  const { scanId } = useLocalSearchParams<{ scanId: string }>();
  const [scan, setScan] = useState<RoomScan | null>(null);
  const [roomName, setRoomName] = useState('');
  const [error, setError] = useState('');
  const layout = useMemo(() => scan ? parseLayout(scan.layoutJson) : null, [scan]);

  useFocusEffect(useCallback(() => {
    let active = true;
    Promise.all([getRoomScanById(scanId), getRooms()]).then(([nextScan, rooms]) => {
      if (!active) return;
      setScan(nextScan);
      setRoomName(rooms.find((room) => room.id === nextScan?.roomId)?.name || 'Room');
      setError('');
    }).catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : 'Could not load scan.'); });
    return () => { active = false; };
  }, [scanId]));

  return <Screen title={scan?.mode === 'ar' ? 'AR scan' : 'Photo scan'}
    subtitle={scan ? `${roomName} · ${new Date(scan.createdAt).toLocaleString()}` : 'Saved room scan'} onBack={() => router.back()}>
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {!error && !scan ? <EmptyState icon="photo" title="Scan unavailable" message="This scan may have been removed." /> : null}
    {scan ? <>
      {scan.previewUri ? <Image source={{ uri: scan.previewUri }} style={styles.image} resizeMode="contain"
        accessibilityLabel={`Saved ${scan.mode} scan of ${roomName}`} /> : null}
      {scan.mode === 'ar' ? <View style={styles.card}>
        <Text style={styles.heading}>Estimated room sketch</Text>
        <Text style={styles.note}>Top down view of detected surfaces, depth points, and where the phone moved.</Text>
        {!scan.previewUri && layout ? <ArSketch layout={layout} /> : null}
        {!scan.previewUri && !layout ? <Text style={styles.note}>The saved AR layout could not be read.</Text> : null}
        <Text style={styles.legend}>Light blue: surfaces   Dark blue: walls   Blue dots: depth   Orange dots: phone path</Text>
        <Text style={styles.note}>Estimated geometry from this scan only. The map may drift or miss obstacles and cannot be used as a safe route.</Text>
      </View> : null}
      {scan.mode === 'ar' && layout?.summary ? <View style={styles.card}>
        <Text style={styles.heading}>Scan details</Text>
        <Text style={styles.body}>Horizontal surfaces: {layout.summary.horizontalPlanes ?? 0}</Text>
        <Text style={styles.body}>Vertical surfaces: {layout.summary.verticalPlanes ?? 0}</Text>
        {typeof layout.summary.averageDepthMeters === 'number' ?
          <Text style={styles.body}>Average sampled depth: {layout.summary.averageDepthMeters.toFixed(1)} m</Text> : null}
        <Text style={styles.body}>Depth mode: {layout.depthMode === 'raw' ? 'Raw Depth with confidence' :
          layout.depthMode === 'automatic' ? 'Automatic depth estimates' : 'Surface detection only'}</Text>
        {layout.depthMetrics?.savedPoints ? <Text style={styles.body}>Saved depth points: {layout.depthMetrics.savedPoints.toLocaleString()}</Text> : null}
        {layout.depthMetrics?.keyframes ? <Text style={styles.body}>New depth frames: {layout.depthMetrics.keyframes}</Text> : null}
        {typeof layout.trackingMetrics?.coverageCells0_5m === 'number' ?
          <Text style={styles.body}>Mapped areas (0.5 m grid): {layout.trackingMetrics.coverageCells0_5m}</Text> : null}
        {typeof layout.trackingMetrics?.trackingLossEvents === 'number' ?
          <Text style={styles.body}>Tracking interruptions: {layout.trackingMetrics.trackingLossEvents}</Text> : null}
        {typeof layout.performanceMetrics?.meanFrameWorkMs === 'number' ?
          <Text style={styles.body}>Average scan frame work: {layout.performanceMetrics.meanFrameWorkMs.toFixed(1)} ms</Text> : null}
        <Text style={styles.note}>Depth points are confidence filtered and thinned for this saved view. Measurements need checking in the room.</Text>
      </View> : null}
      {scan.mode === 'photo' && !scan.previewUri ? <EmptyState icon="photo" title="Photo unavailable"
        message="The image file for this saved scan could not be found." /> : null}
      {scan.notes ? <View style={styles.card}><Text style={styles.heading}>Notes</Text><Text style={styles.body}>{scan.notes}</Text></View> : null}
    </> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  error: { color: '#9D2330', fontSize: 16 },
  image: { width: '100%', height: 360, borderRadius: 14, backgroundColor: palette.surfaceMuted },
  card: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 14, padding: 16, gap: 10 },
  heading: { color: palette.text, fontSize: 19, fontWeight: '800' },
  body: { color: palette.text, fontSize: 16, lineHeight: 23 },
  note: { color: palette.mutedText, fontSize: 14, lineHeight: 21 },
  legend: { color: palette.primary, fontSize: 13, lineHeight: 19 },
  sketch: { width: 268, height: 268, alignSelf: 'center', borderRadius: 12, borderWidth: 1, borderColor: palette.border,
    backgroundColor: palette.background, overflow: 'hidden' },
  plane: { position: 'absolute', borderRadius: 4, borderWidth: 1, borderColor: palette.accent, backgroundColor: '#BBD6F2' },
  wall: { backgroundColor: palette.primary, borderColor: palette.primary },
  depthPoint: { position: 'absolute', width: 4, height: 4, borderRadius: 2, backgroundColor: '#4C88C7' },
  pathPoint: { position: 'absolute', width: 6, height: 6, borderRadius: 3, backgroundColor: '#EC8A2F' },
});
