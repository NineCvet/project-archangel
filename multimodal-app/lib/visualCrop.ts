import * as FileSystem from 'expo-file-system';
import { NativeModules, Platform } from 'react-native';

import type { Detection } from './vision';

type NormalizedRegion = Pick<Detection, 'x' | 'y' | 'width' | 'height'>;
type CroppedImage = { uri: string; width: number; height: number };
type NativeVisionCrop = {
  cropImage(uri: string, x: number, y: number, width: number, height: number): Promise<CroppedImage>;
};
type VisualInput = CroppedImage & {
  kind: 'candidate' | 'full-frame';
  region?: NormalizedRegion;
  dispose(): Promise<void>;
};

export function selectVisualDetailRegion(detections: Detection[], target: string, alternatives: string[] = []):
NormalizedRegion | null {
  const labels = [target, ...alternatives].filter(Boolean);
  const strong = detections.filter((d) => labels.includes(d.label.toLowerCase()) && d.score >= 0.65 && d.score <= 1);
  // A single plausible category region is useful for a detail view. Competing regions keep the full frame.
  if (strong.length !== 1) return null;
  const { x, y, width, height } = strong[0];
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 ||
      x >= 1 || y >= 1 || x + width <= 0 || y + height <= 0) return null;
  const left = Math.max(0, x - width * 0.35);
  const top = Math.max(0, y - height * 0.25);
  const right = Math.min(1, x + width * 1.35);
  const bottom = Math.min(1, y + height * 1.25);
  if (left === 0 && top === 0 && right === 1 && bottom === 1) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export async function createVisualDetailCrop(imageUri: string, detections: Detection[], target: string,
  alternatives: string[] = []): Promise<VisualInput | null> {
  const native = NativeModules.ArchangelVision as NativeVisionCrop | undefined;
  if (Platform.OS !== 'android' || !native?.cropImage) return null;
  const region = selectVisualDetailRegion(detections, target, alternatives);
  try {
    const { x, y, width, height } = region ?? { x: 0, y: 0, width: 1, height: 1 };
    const image = await native.cropImage(imageUri, x, y, width, height);
    if (!image?.uri || image.uri === imageUri) return null;
    return {
      ...image, kind: region ? 'candidate' : 'full-frame', ...(region ? { region } : {}),
      dispose: async () => { await FileSystem.deleteAsync(image.uri, { idempotent: true }).catch(() => undefined); },
    };
  } catch {
    return null;
  }
}
