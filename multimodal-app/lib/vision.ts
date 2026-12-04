import { NativeModules, Platform } from 'react-native';

export type Detection = {
  label: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DetectionResult = { detections: Detection[]; model: string };

type VisionModule = { detectImage: (uri: string) => Promise<DetectionResult> };

export async function detectImage(uri: string): Promise<DetectionResult> {
  const module = NativeModules.ArchangelVision as VisionModule | undefined;
  if (Platform.OS !== 'android' || !module?.detectImage) {
    throw new Error('On-device detection requires the Android development build.');
  }
  return module.detectImage(uri);
}
