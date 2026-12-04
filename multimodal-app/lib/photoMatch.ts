import { NativeModules, Platform } from 'react-native';

import { resolveSavedItemMatches } from './searchLogic';
import type { MemoryItem } from './types';

export type PhotoRegion = { x: number; y: number; width: number; height: number };

export type PhotoTrackingObservation = PhotoRegion & {
  confidence: number;
  seedSimilarity: number;
  ambiguityMargin: number;
  elapsedMs: number;
};

export function isPhotoRegion(value: unknown): value is PhotoRegion {
  if (!value || typeof value !== 'object') return false;
  const { x, y, width, height } = value as PhotoRegion;
  return [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= 1 && y + height <= 1;
}

export type PhotoMatchCandidate = PhotoRegion & { score: number; source: string };

export type PhotoMatchResult = PhotoRegion & {
  score: number;
  secondScore: number;
  possibleMatch: boolean;
  referenceX: number;
  referenceY: number;
  referenceWidth: number;
  referenceHeight: number;
  candidateCount: number;
  inferenceMs: number;
  model: string;
  referenceIndex?: number;
  candidates?: PhotoMatchCandidate[];
  oracleScore?: number;
  visibleMarkMatch?: boolean;
  trackingRegion?: PhotoRegion;
  photographedMark?: {
    advisory: boolean;
    status: 'checked' | 'unavailable';
    fallbackAttempted?: boolean;
    rawObjectAttempted?: boolean;
    candidateSource?: string;
    candidateRegion?: PhotoRegion;
    evidenceRegion?: PhotoRegion;
    crop?: 'enclosing' | 'trimmed' | 'contained-grid' | 'raw-object';
    photoSimilarity?: number;
    accepted?: boolean;
    referenceKeypoints?: number;
    candidateKeypoints?: number;
    distinctMutualMatches?: number;
    similarityInliers?: number;
    referenceSpanX?: number;
    referenceSpanY?: number;
    medianReprojectionErrorPx?: number;
    matchCenterX?: number;
    matchCenterY?: number;
    inferenceMs: number;
  };
  identityEvidence?: {
    expectedMark: string;
    referenceMarkPresent?: boolean;
    candidateMarkPresent?: boolean;
    oracleMarkPresent?: boolean;
    status: 'checked' | 'ineligible' | 'unavailable' | 'partial';
    inferenceMs: number;
    diagnosticMs?: number;
  };
};

/** A personal-item advisory needs a verified mark in a box the user can inspect. */
export function photographedMarkCandidate(result: Pick<PhotoMatchResult, 'photographedMark'> | null | undefined): PhotoRegion | null {
  const mark = result?.photographedMark;
  return mark?.advisory === true && mark.status === 'checked' && isPhotoRegion(mark.candidateRegion)
    ? mark.candidateRegion : null;
}

type PhotoMatchModule = {
  matchImage: (referenceUri: string, sceneUri: string, targetName: string) => Promise<PhotoMatchResult>;
  matchImages?: (referenceUris: string[], sceneUri: string, targetName: string,
    diagnosticRegionJson: string, logCandidates: boolean) => Promise<PhotoMatchResult>;
  matchImagesWithMark?: (referenceUris: string[], sceneUri: string, targetName: string,
    diagnosticRegionJson: string, logCandidates: boolean, referenceMarkJson: string) => Promise<PhotoMatchResult>;
  startPhotoTracking?: (uri: string, regionJson: string, atMs: number, sessionId: string) => Promise<boolean>;
  updatePhotoTracking?: (uri: string, atMs: number, sessionId: string) => Promise<PhotoTrackingObservation | null>;
  stopPhotoTracking?: (sessionId: string) => Promise<void>;
};

function photoModule(): PhotoMatchModule | undefined {
  return Platform.OS === 'android' ? NativeModules.ArchangelPhotoMatch : undefined;
}

export function getSavedPhotoReferenceItems(items: MemoryItem[], itemName: string): (MemoryItem & { imageUri: string })[] {
  const seen = new Set<string>();
  return resolveSavedItemMatches(items, itemName).matches
    .filter((item): item is MemoryItem & { imageUri: string } => {
      if (!item.imageUri || seen.has(item.imageUri)) return false;
      seen.add(item.imageUri);
      return true;
    }).slice(0, 3);
}

export function getSavedPhotoReferences(items: MemoryItem[], itemName: string): string[] {
  return getSavedPhotoReferenceItems(items, itemName).map(({ imageUri }) => imageUri);
}

export function canMatchSavedPhotos(): boolean {
  return !!photoModule()?.matchImage;
}

export const canMatchPhotographedMarks = () => !!photoModule()?.matchImagesWithMark;
export const canTrackPhotos = () => !!photoModule()?.startPhotoTracking;

export async function startPhotoTracking(uri: string, region: PhotoRegion, atMs: number, sessionId: string) {
  return await photoModule()?.startPhotoTracking?.(uri, JSON.stringify(region), atMs, sessionId) ?? false;
}

export async function updatePhotoTracking(uri: string, atMs: number, sessionId: string) {
  return await photoModule()?.updatePhotoTracking?.(uri, atMs, sessionId) ?? null;
}

export async function stopPhotoTracking(sessionId: string) {
  await photoModule()?.stopPhotoTracking?.(sessionId);
}

export async function matchSavedPhotos(referenceUris: string[], sceneUri: string, targetName: string,
  diagnostics?: { oracleRegion?: PhotoRegion }, referenceMarkRegion?: PhotoRegion): Promise<PhotoMatchResult> {
  const module = photoModule();
  if (!module?.matchImage) {
    throw new Error('Saved-photo matching requires the Android experiment build.');
  }
  if (!referenceUris.length) throw new Error('Save a reference photo before trying photo match.');
  const diagnosticRegion = diagnostics?.oracleRegion ? JSON.stringify(diagnostics.oracleRegion) : '';
  if (referenceMarkRegion) {
    if (!isPhotoRegion(referenceMarkRegion)) throw new Error('Select a valid detail on the first saved photo.');
    if (!module.matchImagesWithMark) throw new Error('Update the Android build to compare photographed marks.');
    return module.matchImagesWithMark(referenceUris, sceneUri, targetName,
      diagnosticRegion, !!diagnostics, JSON.stringify(referenceMarkRegion));
  }
  if (module.matchImages) {
    return module.matchImages(referenceUris, sceneUri, targetName, diagnosticRegion, !!diagnostics);
  }
  if (diagnostics && (diagnostics.oracleRegion || referenceUris.length > 1)) {
    throw new Error('Update the Android build to use multiple reference photos or labeled replay regions.');
  }
  return module.matchImage(referenceUris[0], sceneUri, targetName);
}
