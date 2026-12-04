import * as FileSystem from 'expo-file-system';
import { NativeModules, Platform } from 'react-native';

import { experimentVariant, isNativeQaReplayBuild } from './buildVariant';
import { isPhotoRegion, type PhotoRegion } from './photoMatch';

export type TrackingReplayFrame = { file: string; atMs: number };

type PhotoReplay = {
  file: string;
  mode: 'item' | 'scene';
  request: string;
  reference?: string;
  references?: string[];
  oracleRegion?: PhotoRegion;
  referenceMarkRegion?: PhotoRegion;
  trackingFrames?: TrackingReplayFrame[];
};

const photoName = /^[a-z0-9][a-z0-9_-]*\.(?:jpg|jpeg|png|webp)$/i;

export function isAndroidReplayEnabled(): boolean {
  return Platform.OS === 'android' && (__DEV__ || NativeModules.ArchangelExperimentMetrics?.qaReplay === true);
}

function replayDirectory() {
  if (!FileSystem.cacheDirectory) throw new Error('App cache is unavailable.');
  return `${FileSystem.cacheDirectory}archangel-replay/`;
}

export async function stagedPhotoUri(file: string): Promise<string> {
  if (file !== file.trim() || !photoName.test(file)) throw new Error('Use a staged JPEG, PNG, or WebP filename.');
  const uri = `${replayDirectory()}${file}`;
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || info.isDirectory || info.size === 0) throw new Error(`Test photo ${file} is missing or empty.`);
  return uri;
}

export async function loadPhotoReplay(): Promise<PhotoReplay> {
  if (!isAndroidReplayEnabled()) throw new Error('Photo replay requires an Android test build.');
  const input: unknown = JSON.parse(await FileSystem.readAsStringAsync(`${replayDirectory()}input.json`));
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a photo replay object.');
  const { file, mode = 'item', request, reference, references, oracleRegion, referenceMarkRegion, trackingFrames } = input as Record<string, unknown>;
  if (typeof file !== 'string' || (reference !== undefined && typeof reference !== 'string')) {
    throw new Error('Set a filename for the scene and its optional reference photo.');
  }
  if (mode !== 'item' && mode !== 'scene') throw new Error('Use item or scene for the replay mode.');
  if (references !== undefined && (reference !== undefined || !Array.isArray(references) || references.length < 1 ||
    references.length > 3 || references.some((entry) => typeof entry !== 'string') || new Set(references).size !== references.length)) {
    throw new Error('Use one to three distinct staged references, or a single reference filename.');
  }
  let region: PhotoRegion | undefined;
  if (oracleRegion !== undefined) {
    if (mode !== 'item' || !isPhotoRegion(oracleRegion)) {
      throw new Error('Use a normalized replay region inside the scene image.');
    }
    region = oracleRegion;
  }
  const hasReference = !!(reference || references);
  if (referenceMarkRegion !== undefined && (mode !== 'item' || !hasReference || !isPhotoRegion(referenceMarkRegion))) {
    throw new Error('Select a normalized mark region on the first replay reference.');
  }
  let frames: TrackingReplayFrame[] | undefined;
  if (trackingFrames !== undefined) {
    if (mode !== 'item' || !hasReference || !Array.isArray(trackingFrames) || trackingFrames.length < 1 || trackingFrames.length > 4) {
      throw new Error('Provide up to four tracking frames for a replay with a saved photo.');
    }
    let lastMs = 0;
    frames = [];
    for (const frame of trackingFrames) {
      if (!frame || typeof frame.file !== 'string' || !Number.isSafeInteger(frame.atMs) || frame.atMs <= lastMs) {
        throw new Error('Tracking replay frames need filenames and increasing times after the starting image.');
      }
      await stagedPhotoUri(frame.file);
      frames.push({ file: frame.file, atMs: frame.atMs });
      lastMs = frame.atMs;
    }
  }
  const requestText = typeof request === 'string' ? request.trim() : '';
  if (mode === 'item' && !requestText) throw new Error('Enter an item request for the replay.');
  await stagedPhotoUri(file);
  if (reference !== undefined) await stagedPhotoUri(reference);
  if (references) await Promise.all(references.map(stagedPhotoUri));
  return { file, mode, request: requestText, reference, ...(references ? { references } : {}),
    ...(region ? { oracleRegion: region } : {}), ...(isPhotoRegion(referenceMarkRegion) ? { referenceMarkRegion } : {}),
    ...(frames ? { trackingFrames: frames } : {}) };
}

export async function writePhotoReplayEvidence(evidence: Record<string, unknown>): Promise<void> {
  if (!isAndroidReplayEnabled()) return;
  const result = isNativeQaReplayBuild ? { ...evidence, variant: experimentVariant.id } : evidence;
  await FileSystem.writeAsStringAsync(`${replayDirectory()}result.json`, JSON.stringify(result)).catch(() => undefined);
}
