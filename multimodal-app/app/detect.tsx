import { CameraView, useCameraPermissions } from 'expo-camera';
import * as FileSystem from 'expo-file-system';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Image, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { SpeechToTextButton } from '@/components/SpeechToTextButton';
import { CameraBackButton } from '@/components/archangel/CameraBackButton';
import { PhotoMarkSelection } from '@/components/archangel/PhotoMarkSelection';
import { palette } from '@/components/archangel/theme';
import { createCameraTrackingSighting, handOffCameraTrackingSighting, type AssistantContext,
  type CameraTrackingSighting } from '@/lib/assistantLogic';
import { experimentVariant } from '@/lib/buildVariant';
import { getAssistantSettings, getMemoryItems, getModelSelections, getProfilePreferences, getRoomScans, getRooms,
  getMemoryItemPhotoMark, markItemLookedFor, saveFoundLocationHint, saveMemoryItemPhotoMark,
  type AssistantSettings, type ProfilePreferences } from '@/lib/database';
import { markActivePhase } from '@/lib/experimentLog';
import { runLocalAgent, type AgentEvidence } from '@/lib/localAgent';
import { analyzeImageWithLocalModel, answerWithVisualAndTextModel, isOfflineModelReady, LocalModelTimeoutError,
  localModels, parseVisualEvidence,
  type LocalModelId, type VisualModelId } from '@/lib/localLlm';
import { canMatchPhotographedMarks, canMatchSavedPhotos, canTrackPhotos, getSavedPhotoReferenceItems, matchSavedPhotos,
  photographedMarkCandidate, startPhotoTracking, stopPhotoTracking, updatePhotoTracking,
  type PhotoMatchResult, type PhotoRegion } from '@/lib/photoMatch';
import { isAndroidReplayEnabled, loadPhotoReplay, stagedPhotoUri, writePhotoReplayEvidence, type TrackingReplayFrame } from '@/lib/photoReplay';
import { selectRelevantRecords } from '@/lib/promptRegistry';
import { describeSpecificVisualItemEvidence, isSpecificItemSearch, makeSceneSummary, makeSearchFeedback,
  makeSpecificItemQuestion, qualifyVisualItemReply, resolveSavedItemMatches, type SearchFeedback } from '@/lib/searchLogic';
import { speak, stopSpeaking } from '@/lib/speech';
import { detectImage, type Detection } from '@/lib/vision';
import { createVisualDetailCrop } from '@/lib/visualCrop';

type ScanMode = 'item' | 'scene';
type SavedPhotoMark = { itemId: string; uri: string; region: PhotoRegion };
const photoTrackingGapMs = 1400;
const photoTrackingLifetimeMs = 5000;
const photographedMarkMessage = 'The mark looks like the one on your saved photo. Confirm only if you recognize the item.';
type TrackView = {
  phase: 'starting' | 'tracking' | 'lost';
  region?: PhotoRegion;
  replayStep?: 'tracked' | 'lost';
  lastSighting?: CameraTrackingSighting;
};
type TrackRun = {
  id: string;
  startedAt: number;
  lastRegion: PhotoRegion;
  lastSighting?: CameraTrackingSighting;
  frames: TrackingReplayFrame[];
  index: number;
  pending: boolean;
  next?: ReturnType<typeof setTimeout>;
  expires?: ReturnType<typeof setTimeout>;
};

function lastSeenMessage(sighting?: CameraTrackingSighting): string {
  if (!sighting) return 'Tracking ended before the app could record a sighting. Scan and confirm a new view to continue.';
  const { side } = sighting;
  return `Track lost. Last seen near the ${side} of the previous scan. Scan and confirm a new view to continue.`;
}

export default function ScanScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    mode?: ScanMode; target?: string; itemName?: string; replayFile?: string;
  }>();
  const replayFile = isAndroidReplayEnabled() && typeof params.replayFile === 'string'
    ? params.replayFile : '';
  const mode: ScanMode = params.mode === 'scene' ? 'scene' : 'item';
  const target = typeof params.target === 'string' ? params.target : '';
  const itemName = typeof params.itemName === 'string' ? params.itemName : target;
  const specificItem = mode === 'item' && isSpecificItemSearch(itemName, target);
  const camera = useRef<CameraView>(null);
  const busyRef = useRef(false);
  const autoRef = useRef(false);
  const focusedRef = useRef(false);
  const activeRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAnnouncement = useRef('');
  const previewUriRef = useRef<string | null>(null);
  const tracking = useRef<TrackRun | null>(null);
  const replayTrackFrames = useRef<TrackingReplayFrame[]>([]);
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraReady, setCameraReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoScan, setAutoScan] = useState(false);
  const [status, setStatus] = useState(replayFile ? 'Test photo ready to replay.' : 'Point the rear camera toward the area, then capture a scan.');
  const [scanReady, setScanReady] = useState(false);
  const [replayFinished, setReplayFinished] = useState(false);
  const [feedback, setFeedback] = useState<SearchFeedback | null>(null);
  const [detections, setDetections] = useState<Detection[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [screenReaderEnabled, setScreenReaderEnabled] = useState(false);
  const [locationHint, setLocationHint] = useState('');
  const [savedHint, setSavedHint] = useState('');
  const [visualModel, setVisualModel] = useState<VisualModelId>('detector');
  const [visualReady, setVisualReady] = useState(false);
  const [visualAnswer, setVisualAnswer] = useState('');
  const [photoMatch, setPhotoMatch] = useState<PhotoMatchResult | null>(null);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [replayPreview, setReplayPreview] = useState<{ uri: string; loaded: boolean } | null>(null);
  const [previewAspect, setPreviewAspect] = useState(4 / 3);
  const [trackView, setTrackView] = useState<TrackView | null>(null);
  const [trackBusy, setTrackBusy] = useState(false);
  const [selectingMark, setSelectingMark] = useState(false);
  const [savedMark, setSavedMark] = useState<SavedPhotoMark | null>(null);
  const savingMark = useRef(false);
  const [conversationModel, setConversationModel] = useState<LocalModelId>('qwen3');
  const [textReady, setTextReady] = useState(false);
  const [context, setContext] = useState<AssistantContext>({ items: [], rooms: [], scans: [] });
  const [assistantSettings, setAssistantSettings] = useState<AssistantSettings>({ mode: 'offline', serverUrl: '', accessCode: '', model: 'gpt-6-luna' });
  const [profile, setProfile] = useState<ProfilePreferences>({ ageBand: 'adult', detail: 'balanced',
    vocabulary: 'standard', speakingRate: 0.86 });
  const onlineVision = !replayFile && assistantSettings.mode === 'online' && profile.ageBand !== 'child' &&
    (experimentVariant.id === 'BASE' || experimentVariant.id === 'O1');
  const useDefaultPhotoMatch = experimentVariant.id === 'BASE' && (specificItem || !target) && !onlineVision && canMatchSavedPhotos();
  const isPhotoExperiment = experimentVariant.id === 'D1';
  const supportsMarkVerification = specificItem && experimentVariant.architecture === 'vlm' && canMatchPhotographedMarks();
  const usesDirectPhotoMatch = mode === 'item' && (isPhotoExperiment || useDefaultPhotoMatch);
  const savedReferenceItems = useMemo(() => usesDirectPhotoMatch || supportsMarkVerification
    ? getSavedPhotoReferenceItems(context.items, itemName) : [],
  [context.items, itemName, supportsMarkVerification, usesDirectPhotoMatch]);
  const usingSavedPhotos = usesDirectPhotoMatch && (isPhotoExperiment || savedReferenceItems.length > 0 || photoMatch !== null);
  const firstReference = savedReferenceItems[0]?.imageUri;
  const firstReferenceId = savedReferenceItems[0]?.id;
  const storedRegion = savedMark && savedMark.itemId === firstReferenceId && savedMark.uri === firstReference
    ? savedMark.region : undefined;
  const activeTrack = trackView?.phase === 'starting' || trackView?.phase === 'tracking';
  const readyToTrack = isPhotoExperiment && confirmed && canTrackPhotos() && !!photoMatch?.trackingRegion && !!previewUri &&
    (!replayFile || replayTrackFrames.current.length > 0) && !trackView;
  const canConfirm = mode === 'item' && (feedback?.detection != null || !!visualAnswer) && !confirmed && !selectingMark && !busy;

  useEffect(() => {
    let mounted = true;
    const listener = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReaderEnabled);
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (mounted) setScreenReaderEnabled(enabled);
    }).catch(() => undefined);
    return () => { mounted = false; listener.remove(); };
  }, []);
  const releaseTracking = useCallback(() => {
    const run = tracking.current;
    tracking.current = null;
    if (!run) return;
    clearTimeout(run.next);
    clearTimeout(run.expires);
    void stopPhotoTracking(run.id).catch(() => undefined);
  }, []);

  useFocusEffect(useCallback(() => {
    let focused = true;
    focusedRef.current = true;
    activeRef.current = AppState.currentState === 'active';
    setScanReady(false);
    setSavedMark(null);
    setSelectingMark(false);
    if (replayFile) setReplayFinished(false);
    Promise.all([getModelSelections(), getAssistantSettings(), getProfilePreferences(),
      getMemoryItems(), getRooms(), getRoomScans()]).then(async ([selection, settings, preferences, items, rooms, scans]) => {
      if (!focused) return;
      setVisualModel(selection.camera);
      setConversationModel(selection.conversation);
      setAssistantSettings(settings);
      setProfile(preferences);
      setContext({ items, rooms, scans });
      if (!replayFile && mode === 'item' && (isPhotoExperiment || supportsMarkVerification)) {
        const [reference] = getSavedPhotoReferenceItems(items, itemName);
        if (reference) {
          const region = await getMemoryItemPhotoMark(reference.id, reference.imageUri).catch(() => null);
          if (!focused) return;
          if (region) setSavedMark({ itemId: reference.id, uri: reference.imageUri, region });
        }
      }
      const visual = selection.camera !== 'detector' && await isOfflineModelReady(selection.camera);
      if (!focused) return;
      setVisualReady(visual);
      const { architecture } = experimentVariant;
      const needsText = architecture === 'combo' || architecture === 'agent' || architecture === 'agent-verified';
      const text = needsText && await isOfflineModelReady(selection.conversation);
      if (!focused) return;
      setTextReady(text);
      setScanReady(true);
    }).catch((error) => {
      if (!focused) return;
      const reason = error instanceof Error ? error.message : 'Could not read camera settings.';
      setStatus(replayFile ? `Replay error: ${reason}` : reason);
      if (replayFile) setReplayFinished(true);
    });
    return () => {
      focused = false;
      focusedRef.current = false;
      activeRef.current = false;
      autoRef.current = false;
      setAutoScan(false);
      releaseTracking();
      setTrackView(null);
      setTrackBusy(false);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      if (previewUriRef.current) void FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => undefined);
      previewUriRef.current = null;
      stopSpeaking();
    };
  }, [isPhotoExperiment, itemName, mode, releaseTracking, replayFile, supportsMarkVerification]));

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      activeRef.current = state === 'active' && focusedRef.current;
      if (state === 'active') return;
      autoRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      setAutoScan(false);
      const run = tracking.current;
      if (run) {
        releaseTracking();
        setTrackView({ phase: 'lost', lastSighting: run.lastSighting });
        setTrackBusy(false);
        setStatus(lastSeenMessage(run.lastSighting));
      }
      stopSpeaking();
    });
    return () => listener.remove();
  }, [releaseTracking]);

  useEffect(() => {
    if (mode !== 'item' || !itemName.trim()) return;
    let cancelled = false;
    getMemoryItems().then((items) => {
      if (cancelled || !activeRef.current) return;
      const [memory] = resolveSavedItemMatches(items, itemName).matches;
      if (!memory) return;
      const hint = memory.likelyZone || memory.notes;
      setSavedHint(hint);
      if (replayFile) return;
      void markItemLookedFor(memory.id).catch(() => undefined);
      const message = `Last saved location for ${itemName}: ${hint}. This is a memory, not a current detection.`;
      setStatus(message);
      speak(message);
    }).catch(() => undefined);
    return () => { cancelled = true; stopSpeaking(); };
  }, [mode, itemName, replayFile]);

  const title = useMemo(() => mode === 'scene' ? 'Describe scene' : `Find ${itemName}`, [mode, itemName]);
  let replayStatusId: string | undefined;
  if (replayFile && replayFinished) {
    if (!scanReady) replayStatusId = 'archangel-replay-setup-error';
    else if (!previewUri || replayPreview?.uri === previewUri) {
      replayStatusId = previewUri && !replayPreview?.loaded ? 'archangel-replay-preview-error' : 'archangel-replay-result';
    }
  }
  if (replayFile && trackView?.replayStep && replayPreview?.uri === previewUri) {
    replayStatusId = replayPreview.loaded ? `archangel-replay-track-${trackView.replayStep}` : 'archangel-replay-preview-error';
  }

  async function scan() {
    if (busyRef.current || savingMark.current || tracking.current || !activeRef.current || !scanReady || (!replayFile && !cameraReady)) return;
    busyRef.current = true;
    setBusy(true);
    setConfirmed(false);
    setFeedback(null);
    setVisualAnswer('');
    setPhotoMatch(null);
    setPreviewUri(null);
    setReplayPreview(null);
    setTrackView(null);
    replayTrackFrames.current = [];
    if (replayFile) setReplayFinished(false);
    if (previewUriRef.current) {
      void FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => undefined);
      previewUriRef.current = null;
    }
    if (!autoRef.current) setStatus('Analyzing this image on your device...');
    let capturedUri: string | null = null;
    let detail: Awaited<ReturnType<typeof createVisualDetailCrop>> = null;
    let nativeVisualSettled: Promise<void> | undefined;
    try {
      let imageUri: string;
      let aspect = 4 / 3;
      const replay = replayFile ? await loadPhotoReplay() : undefined;
      if (replay) {
        if (experimentVariant.id === 'O1') throw new Error('This replay runs local models. Choose an offline build.');
        if (replay.file !== replayFile) throw new Error('The staged replay changed. Reopen the test photo.');
        imageUri = await stagedPhotoUri(replayFile);
      } else {
        if (!camera.current) return;
        await markActivePhase('camera_capture_start');
        const photo = await camera.current.takePictureAsync({ quality: 0.45, skipProcessing: false, shutterSound: false });
        if (!photo?.uri) throw new Error('The camera did not return an image.');
        imageUri = capturedUri = photo.uri;
        aspect = photo.width && photo.height ? photo.width / photo.height : aspect;
        await markActivePhase('camera_capture_end');
      }
      const showMatchPreview = async (result: PhotoMatchResult) => {
        if (replayFile) {
          const size = await Image.getSize(imageUri).catch(() => null);
          if (size?.width && size.height) aspect = size.width / size.height;
        }
        if (!activeRef.current) return false;
        setPhotoMatch(result);
        setPreviewUri(imageUri);
        setPreviewAspect(aspect);
        previewUriRef.current = capturedUri;
        capturedUri = null;
        return true;
      };
      const stagedReferences = replay?.references ?? (replay?.reference ? [replay.reference] : []);
      const referencesForScan = () => stagedReferences.length ? Promise.all(stagedReferences.map(stagedPhotoUri))
        : savedReferenceItems.map(({ imageUri }) => imageUri);
      const referenceUris = usesDirectPhotoMatch ? await referencesForScan() : [];
      if (usesDirectPhotoMatch && (isPhotoExperiment || referenceUris.length > 0)) {
        if (!referenceUris.length) throw new Error(`Save a photo of ${itemName} in Memory before trying photo match.`);
        await markActivePhase('photo_match_start', { model: 'saved_photo' });
        const referenceMark = isPhotoExperiment ? (replayFile ? replay?.referenceMarkRegion : storedRegion) : undefined;
        const result = await matchSavedPhotos(referenceUris, imageUri, itemName,
          replay ? { oracleRegion: replay.oracleRegion } : undefined, referenceMark);
        if (replayFile) await writePhotoReplayEvidence({ backend: 'saved-photo', ...result });
        await markActivePhase('photo_match_end', { model: result.model, score: result.score,
          possible_match: result.possibleMatch, candidates: result.candidateCount,
          inference_ms: result.inferenceMs, visible_mark_match: result.visibleMarkMatch === true });
        if (!await showMatchPreview(result)) return;
        const photoMarkAdvisory = isPhotoExperiment && result.photographedMark?.advisory === true;
        const message = result.possibleMatch
          ? `Possible photo match for ${itemName}. Check the highlighted area and confirm the item yourself.`
          : photoMarkAdvisory
            ? photographedMarkMessage
            : result.visibleMarkMatch && result.identityEvidence?.expectedMark
            ? `I can read ${result.identityEvidence.expectedMark} on a similar-looking item. Check the highlighted area to see if it is yours.`
            : referenceMark ? `No confident photo match for ${itemName}. Move closer and bring the mark into view.`
              : `No confident photo match for ${itemName}. Move slowly, improve the light, and scan again.`;
        replayTrackFrames.current = replay?.trackingFrames ?? [];
        setVisualAnswer(result.possibleMatch || photoMarkAdvisory ? message : '');
        if (isPhotoExperiment && (result.possibleMatch || photoMarkAdvisory)) stopAutoScan();
        setStatus(message);
        void markActivePhase('answer_ready');
        speak(message);
        return;
      }
      const question = mode === 'scene' ? 'Describe the main visible objects and their rough positions in this image.'
        : `Is there a ${itemName || target} visible in this image? Describe its color and rough position if there is one. If you cannot tell, say so.`;
      const alternativeLabels = target === 'cup' && /stanley|tumbler/i.test(itemName) ? ['bottle'] : [];
      const showDetectorResult = async (timedOutModel?: Exclude<VisualModelId, 'detector'>) => {
        const started = performance.now();
        const canCheckCategory = mode === 'scene' || Boolean(target);
        let result: Awaited<ReturnType<typeof detectImage>> | undefined;
        if (!timedOutModel || canCheckCategory) {
          try {
            result = await detectImage(imageUri);
          } catch (error) {
            if (!timedOutModel) throw error;
          }
        }
        if (!activeRef.current) return;
        const inferenceMs = Math.round(performance.now() - started);
        if (replayFile) {
          await writePhotoReplayEvidence(timedOutModel ? {
            backend: result ? 'detector-fallback' : 'visual-timeout',
            configuredModel: timedOutModel, modelTimedOut: true, ...(result ? { ...result, inferenceMs } : {}),
          } : { backend: 'detector', ...result, inferenceMs });
        }
        if (!activeRef.current) return;
        const detections = result?.detections ?? [];
        setDetections(detections);
        const feedback = result && mode === 'item' ? makeSearchFeedback(detections, target, alternativeLabels, itemName) : null;
        setFeedback(feedback);
        const reply = result
          ? feedback?.message ?? makeSceneSummary(detections)
          : 'Try a closer view or use a saved identifying mark.';
        const message = timedOutModel
          ? `The visual model took too long. ${result ? 'I checked with the category detector. ' : ''}${reply}`
          : reply;
        setStatus(message);
        if (!autoRef.current || message !== lastAnnouncement.current) {
          void markActivePhase('answer_ready'); speak(message);
        }
        lastAnnouncement.current = message;
      };
      if (onlineVision) {
        setStatus('Asking your private vision server about this photo…');
        const info = await FileSystem.getInfoAsync(imageUri);
        if (!info.exists || info.isDirectory || info.size > 2_000_000) {
          throw new Error('This photo exceeds the private server’s 2 MB limit. Try the offline camera model.');
        }
        const imageBase64 = await FileSystem.readAsStringAsync(imageUri, { encoding: FileSystem.EncodingType.Base64 });
        const chosen = selectRelevantRecords(question, context);
        await markActivePhase('inference_start', { model: assistantSettings.model, backend: 'online' });
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), assistantSettings.model === 'ollama' ? 70_000 : 55_000);
        try {
          const response = await fetch(`${assistantSettings.serverUrl}/vision`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${assistantSettings.accessCode}` },
            body: JSON.stringify({ question, imageBase64, history: [], model: assistantSettings.model,
              ageBand: profile.ageBand, detail: profile.detail, vocabulary: profile.vocabulary,
              context: { rooms: chosen.rooms.map((room) => ({ name: room.name, description: room.description })),
                items: chosen.items.map((item) => ({ name: item.name, likelyZone: item.likelyZone,
                  room: context.rooms.find((room) => room.id === item.roomId)?.name, notes: item.notes })) } }),
            signal: controller.signal,
          });
          const result = await response.json();
          if (!response.ok || typeof result.reply !== 'string') throw new Error(result.error || 'Private vision server unavailable.');
          if (result.usage) await markActivePhase('server_response', result.usage);
          await markActivePhase('inference_end', { backend: 'online' });
          if (!activeRef.current) return;
          setVisualAnswer(result.reply);
          setStatus(result.reply);
          if (!autoRef.current || result.reply !== lastAnnouncement.current) {
            void markActivePhase('answer_ready'); speak(result.reply);
          }
          lastAnnouncement.current = result.reply;
          return;
        } finally { clearTimeout(timeout); }
      }
      if ((experimentVariant.architecture === 'combo' || experimentVariant.architecture === 'agent' ||
        experimentVariant.architecture === 'agent-verified') && (!visualReady || !textReady)) {
        throw new Error(`This experiment needs both ${localModels[visualModel === 'detector' ? 'smol500' : visualModel].name} and ${localModels[conversationModel].name}. Download them in Settings.`);
      }
      if (visualModel !== 'detector' && !visualReady) {
        throw new Error(`Download ${localModels[visualModel].name} in Settings before using this camera model.`);
      }
      if (visualModel !== 'detector' && visualReady) {
        const architecture = experimentVariant.architecture;
        const started = performance.now();
        let answer: string;
        let modelError: string | undefined;
        let handoff: { architecture: string; textModel: LocalModelId; visualReply: string;
          visualEvidence: ReturnType<typeof parseVisualEvidence>; agent?: AgentEvidence } | undefined;
        const structuredSpecific = specificItem && (architecture === 'vlm' || architecture === 'baseline');
        const visualQuestion = structuredSpecific ? makeSpecificItemQuestion(itemName, target) : question;
        const mark = supportsMarkVerification ? (replayFile ? replay?.referenceMarkRegion : storedRegion) : undefined;
        let markResult: PhotoMatchResult | undefined;
        let markError: string | undefined;
        if (mark) {
          setStatus('Comparing the identifying mark with your saved photo…');
          await markActivePhase('photo_match_start', { model: 'saved_photo' });
          try {
            markResult = await matchSavedPhotos(await referencesForScan(), imageUri, itemName, undefined, mark);
            await markActivePhase('photo_match_end', { model: markResult.model, inference_ms: markResult.inferenceMs,
              photographed_mark_advisory: !!photographedMarkCandidate(markResult) });
          } catch (error) {
            markError = error instanceof Error ? error.message : 'The saved mark could not be checked.';
            await markActivePhase('photo_match_end', { model: 'saved_photo', error: markError });
          }
          if (!activeRef.current) return;
          if (markResult?.photographedMark?.status === 'checked') {
            const advisory = !!photographedMarkCandidate(markResult);
            const message = advisory ? photographedMarkMessage
              : `No confident photo match for ${itemName}. Move closer and bring the mark into view.`;
            if (replayFile) {
              await writePhotoReplayEvidence({ backend: 'saved-photo', model: markResult.model, configuredModel: visualModel,
                inferenceMs: markResult.inferenceMs, decisionEvidence: 'saved-photographed-mark',
                markVerification: markResult, markAdvisory: advisory });
            }
            if (!await showMatchPreview(markResult)) return;
            setVisualAnswer(advisory ? message : '');
            if (advisory) stopAutoScan();
            setStatus(message);
            if (!autoRef.current || message !== lastAnnouncement.current) {
              void markActivePhase('answer_ready'); speak(message);
            }
            lastAnnouncement.current = message;
            return;
          }
          setStatus('Checking this image with the visual model…');
        }
        try {
          if (structuredSpecific) {
            const detected = target ? await detectImage(imageUri).catch(() => null) : null;
            const cropAlternatives = target === 'bottle' && /\bstanley\b/i.test(itemName) ? ['cup'] : alternativeLabels;
            detail = await createVisualDetailCrop(imageUri, detected?.detections ?? [], target, cropAlternatives);
            try {
              answer = await analyzeImageWithLocalModel(detail?.uri ?? imageUri, visualQuestion, visualModel, 'named-item');
            } catch (error) {
              if (!mark || error instanceof LocalModelTimeoutError) throw error;
              modelError = error instanceof Error ? error.message : 'The visual model could not analyze this photo.';
              answer = '';
            }
          } else if ((architecture === 'combo' || architecture === 'agent' || architecture === 'agent-verified') && textReady) {
            if (architecture === 'combo') {
              const combined = await answerWithVisualAndTextModel(imageUri, question, context, [], profile,
                visualModel, conversationModel);
              answer = combined.answer;
              handoff = { architecture, textModel: conversationModel, visualReply: combined.visualReply,
                visualEvidence: combined.visualEvidence };
            } else {
              const visualReply = await analyzeImageWithLocalModel(imageUri, question, visualModel, true);
              const visualEvidence = parseVisualEvidence(visualReply);
              const agentReply = await runLocalAgent(question, context, [], conversationModel, profile,
                architecture === 'agent-verified', JSON.stringify(visualEvidence));
              answer = agentReply.text;
              handoff = { architecture, textModel: conversationModel, visualReply, visualEvidence,
                agent: agentReply.evidence };
            }
          } else answer = await analyzeImageWithLocalModel(imageUri, question, visualModel);
        } catch (error) {
          if (!(error instanceof LocalModelTimeoutError) || error.kind !== 'visual') throw error;
          if (error.imageUri === capturedUri || error.imageUri === detail?.uri) {
            nativeVisualSettled = error.nativeSettled;
          }
          if (!activeRef.current) return;
          stopAutoScan();
          await showDetectorResult(visualModel);
          return;
        }
        if (!activeRef.current) return;
        const modelReply = answer;
        const structuredEvidence = structuredSpecific ? parseVisualEvidence(modelReply, true) : null;
        const specificEvidence = structuredEvidence ? describeSpecificVisualItemEvidence(structuredEvidence, itemName, target) : null;
        if (specificEvidence) answer = specificEvidence.message;
        else if (mode === 'item') {
          answer = qualifyVisualItemReply(answer, itemName || target, target);
        }
        if (replayFile) await writePhotoReplayEvidence({ backend: 'local-vision-language', model: visualModel,
          inferenceMs: Math.round(performance.now() - started), question: visualQuestion, modelReply,
          decisionEvidence: specificEvidence?.canConfirm ? 'model-mark' : 'model',
          ...(markResult ? { markVerification: markResult } : {}), ...(markError ? { markVerificationError: markError } : {}),
          ...(modelError ? { modelError } : {}),
          ...(handoff ? { handoff } : {}),
          ...(structuredEvidence ? { structuredEvidence } : {}),
          ...(detail ? { imageInput: { kind: detail.kind, width: detail.width, height: detail.height, region: detail.region } } : {}) });
        setVisualAnswer(specificItem && !specificEvidence?.canConfirm ? '' : answer);
        setStatus(answer);
        if (!autoRef.current || answer !== lastAnnouncement.current) {
          void markActivePhase('answer_ready'); speak(answer);
        }
        lastAnnouncement.current = answer;
        return;
      }
      if (replayFile && mode === 'item' && !target) {
        throw new Error('The fast detector cannot identify that item category.');
      }
      await showDetectorResult();
    } catch (error) {
      if (!activeRef.current) return;
      const reason = error instanceof Error ? error.message : 'Scan failed. Please try again.';
      const message = replayFile ? `Replay error: ${reason}` : reason;
      setStatus(message);
      if (!autoRef.current || message !== lastAnnouncement.current) {
        void markActivePhase('answer_ready'); speak(message);
      }
      lastAnnouncement.current = message;
      stopAutoScan();
    } finally {
      const disposePhoto = async () => {
        await detail?.dispose();
        if (capturedUri) await FileSystem.deleteAsync(capturedUri, { idempotent: true }).catch(() => undefined);
      };
      if (nativeVisualSettled) void nativeVisualSettled.then(disposePhoto).catch(() => undefined);
      else await disposePhoto();
      busyRef.current = false;
      setBusy(false);
      if (replayFile && activeRef.current) setReplayFinished(true);
      if (activeRef.current && autoRef.current) timerRef.current = setTimeout(() => { void scan(); }, 1800);
    }
  }

  function stopAutoScan() {
    autoRef.current = false;
    setAutoScan(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }

  function toggleAutoScan() {
    if (autoRef.current) {
      stopAutoScan();
      return;
    }
    autoRef.current = true;
    setAutoScan(true);
    void scan();
  }

  async function saveSelectedMark(region: PhotoRegion) {
    if (replayFile || !firstReferenceId || !firstReference || savingMark.current || !activeRef.current) return;
    savingMark.current = true;
    setStatus('Saving the identifying mark…');
    try {
      await saveMemoryItemPhotoMark(firstReferenceId, firstReference, region);
      if (!activeRef.current) return;
      setSavedMark({ itemId: firstReferenceId, uri: firstReference, region });
      setSelectingMark(false);
      setPhotoMatch(null);
      setVisualAnswer('');
      setPreviewUri(null);
      setStatus('Identifying mark selected on the saved photo. Bring the same mark into view and scan.');
    } catch {
      if (activeRef.current) setStatus('Could not save the identifying mark. Reopen the camera and try again.');
    } finally {
      savingMark.current = false;
    }
  }

  function confirm() {
    if (!canConfirm) return;
    stopAutoScan();
    setConfirmed(true);
    const message = `Nice, you found ${itemName}. Save a location hint or finish.`;
    setStatus(message);
    void markActivePhase('match_confirmed');
    if (!screenReaderEnabled) {
      speak(message, undefined, { measure: false, onStart: () => { void markActivePhase('confirmation_cue_started'); } });
    }
  }

  function loseTrack(run: TrackRun, replayStep = false) {
    if (tracking.current !== run) return;
    releaseTracking();
    setTrackBusy(false);
    setTrackView({ phase: 'lost', lastSighting: run.lastSighting, ...(replayStep ? { replayStep: 'lost' } : {}) });
    const message = lastSeenMessage(run.lastSighting);
    setStatus(message);
    speak(message);
  }

  function expireTrackAt(run: TrackRun, atMs: number) {
    clearTimeout(run.expires);
    const deadline = Math.min(atMs + photoTrackingGapMs, run.startedAt + photoTrackingLifetimeMs);
    run.expires = setTimeout(() => loseTrack(run), Math.max(0, deadline - performance.now()));
  }

  async function analyzeTrackingFrame(run: TrackRun) {
    if (!activeRef.current || tracking.current !== run || run.pending) return;
    const frame = run.frames[run.index];
    if (replayFile && !frame) return;
    run.pending = true;
    setTrackBusy(true);
    setTrackView({ phase: 'tracking' });
    let cameraUri: string | undefined;
    let atMs = frame?.atMs ?? performance.now();
    try {
      let uri: string;
      let aspect = previewAspect;
      if (frame) {
        uri = await stagedPhotoUri(frame.file);
        const size = await Image.getSize(uri);
        aspect = size.width / size.height;
      } else {
        const photo = await camera.current?.takePictureAsync({ quality: 0.45, skipProcessing: false, shutterSound: false });
        if (!photo?.uri) throw new Error('The camera did not return a tracking frame.');
        uri = cameraUri = photo.uri;
        aspect = photo.width / photo.height;
        atMs = performance.now();
      }
      if (tracking.current !== run || !activeRef.current) return;
      const result = await updatePhotoTracking(uri, atMs, run.id);
      if (tracking.current !== run || !activeRef.current) return;
      if (frame) await writePhotoReplayEvidence({ backend: 'photo-tracking', status: result ? 'tracked' : 'lost', atMs,
        ...(result ? { observation: result } : {}), lastSeenRegion: result ?? run.lastRegion });
      if (tracking.current !== run) return;
      if (!result) { loseTrack(run, !!frame); return; }

      run.lastRegion = result;
      run.lastSighting = createCameraTrackingSighting(itemName, result, frame ? 'replay' : 'camera');
      run.index++;
      if (previewUriRef.current) void FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => undefined);
      previewUriRef.current = cameraUri ?? null;
      cameraUri = undefined;
      setPreviewUri(uri);
      setPreviewAspect(aspect);
      setTrackView({ phase: 'tracking', region: result, ...(frame ? { replayStep: 'tracked' } : {}) });
      setStatus('Tracking the item you confirmed in the latest scan.');
      if (!frame) {
        expireTrackAt(run, atMs);
        run.next = setTimeout(() => { void analyzeTrackingFrame(run); }, 150);
      }
    } catch (error) {
      if (tracking.current !== run) return;
      if (frame) await writePhotoReplayEvidence({ backend: 'photo-tracking', status: 'lost', atMs,
        lastSeenRegion: run.lastRegion, error: error instanceof Error ? error.message : 'Tracking failed.' });
      loseTrack(run, !!frame);
    } finally {
      if (cameraUri) void FileSystem.deleteAsync(cameraUri, { idempotent: true }).catch(() => undefined);
      run.pending = false;
      if (tracking.current === run) setTrackBusy(false);
    }
  }

  async function startTracking() {
    const region = photoMatch?.trackingRegion;
    if (!readyToTrack || !previewUri || !region || tracking.current || busyRef.current || !activeRef.current) return;
    stopAutoScan();
    const atMs = replayFile ? 0 : performance.now();
    const run: TrackRun = { id: `${Date.now()}-${Math.random()}`, startedAt: atMs, lastRegion: region, frames: replayTrackFrames.current,
      index: 0, pending: true };
    tracking.current = run;
    setTrackBusy(true);
    setTrackView({ phase: 'starting' });
    try {
      const started = await startPhotoTracking(previewUri, region, atMs, run.id);
      if (tracking.current !== run || !activeRef.current) return;
      if (!started) { loseTrack(run); return; }
      run.lastSighting = createCameraTrackingSighting(itemName, region, replayFile ? 'replay' : 'camera');
      run.pending = false;
      setTrackBusy(false);
      setTrackView({ phase: 'tracking' });
      setStatus(replayFile ? 'Tracking ready. Analyze the next frame.' : 'Finding the confirmed item in the next scan.');
      if (!replayFile) {
        expireTrackAt(run, atMs);
        void analyzeTrackingFrame(run);
      }
    } catch {
      loseTrack(run);
    }
  }

  function reject() {
    stopAutoScan();
    releaseTracking();
    setTrackView(null);
    setTrackBusy(false);
    setConfirmed(false);
    setFeedback(null);
    setVisualAnswer('');
    setPhotoMatch(null);
    setPreviewUri(null);
    if (previewUriRef.current) {
      void FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => undefined);
      previewUriRef.current = null;
    }
    const message = 'Okay. Move the phone and scan again.';
    setStatus(message);
    speak(message);
  }

  async function saveHint() {
    if (!itemName.trim() || !locationHint.trim()) {
      setStatus('Enter a location hint before saving.');
      return;
    }
    try {
      const [memory] = resolveSavedItemMatches(context.items, itemName).matches;
      await saveFoundLocationHint(memory?.name ?? itemName, locationHint);
      setSavedHint(locationHint.trim());
      setLocationHint('');
      setStatus(`Saved the location hint for ${itemName} on this device.`);
      speak(`Location hint saved for ${itemName}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save the hint.');
    }
  }

  function onVoiceCommand(value: string) {
    const command = value.toLowerCase().trim();
    if (/^(yes|correct|found it|that is it|confirm)/.test(command)) confirm();
    else if (/^(no|wrong|not it|try again|scan again)/.test(command)) reject();
    else if (/^(cancel|stop|go back)/.test(command)) router.back();
    else setStatus(`Heard “${value}”. Say yes, no, scan again, or cancel.`);
  }

  const markPreview = (isPhotoExperiment || supportsMarkVerification) && photoMatch?.photographedMark?.advisory === true;
  const markRegion = supportsMarkVerification ? photographedMarkCandidate(photoMatch)
    : markPreview && !photoMatch?.possibleMatch ? photoMatch?.photographedMark?.candidateRegion : null;
  const reportedBox = trackView?.region ?? markRegion ?? (photoMatch &&
    (photoMatch.possibleMatch || markPreview || (photoMatch.visibleMarkMatch && photoMatch.identityEvidence?.expectedMark))
    ? photoMatch : null);

  if (!replayFile && !permission) return <View style={styles.center}><ActivityIndicator /></View>;
  if (!replayFile && !permission?.granted) {
    return (
      <View style={styles.permission}>
        <Text style={styles.title}>Camera permission needed</Text>
        <Text style={styles.body}>The camera is used to scan images on this device. Scans are not saved automatically.</Text>
        {permission?.canAskAgain
          ? <Action label="Allow camera" onPress={requestPermission} />
          : <Action label="Open app settings" onPress={() => { void Linking.openSettings(); }} />}
        <Action label="Go back" onPress={() => router.back()} secondary />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      {!replayFile ? <CameraView ref={camera} style={styles.camera} facing="back" onCameraReady={() => setCameraReady(true)} /> : null}
      <CameraBackButton onPress={() => router.back()} />
      <ScrollView contentContainerStyle={styles.panel} style={styles.panelScroll}>
        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
        <Text style={styles.hint}>Camera model: {usingSavedPhotos ? 'Saved photo matcher' : onlineVision
          ? `Private server · ${assistantSettings.model}` : visualReady && visualModel !== 'detector'
            ? localModels[visualModel].name : 'Fast object detector'}</Text>
        <Text testID={replayStatusId}
          accessibilityLiveRegion="polite" style={styles.body}>{status}</Text>
        {savedHint ? <Text style={styles.hint}>Saved hint: {savedHint}</Text> : null}
        {(isPhotoExperiment || supportsMarkVerification) && !replayFile && firstReferenceId && firstReference &&
            canMatchPhotographedMarks() && !confirmed
          ? selectingMark ? (
            <View style={styles.group}>
              <PhotoMarkSelection key={firstReference} uri={firstReference} onSelect={(region) => { void saveSelectedMark(region); }} />
              <Action label="Cancel mark selection" onPress={() => { if (!savingMark.current) setSelectingMark(false); }} secondary />
            </View>
          ) : <Action label={storedRegion ? 'Change the selected mark' : 'Select a mark on the saved photo'}
            disabled={busy || !scanReady} onPress={() => { stopAutoScan(); setSelectingMark(true); }} secondary /> : null}
        {previewUri && photoMatch ? <View style={styles.preview}>
          <Image key={previewUri} source={{ uri: previewUri }} style={[styles.previewImage, { aspectRatio: previewAspect }]}
            {...(replayFile ? { fadeDuration: 0,
              onLoad: () => setReplayPreview({ uri: previewUri, loaded: true }),
              onError: () => setReplayPreview({ uri: previewUri, loaded: false }) } : {})}
            accessibilityLabel="Photo from the most recent scan" resizeMode="contain" />
          {reportedBox
            ? <View accessibilityLabel={trackView ? 'Tracked item on the latest scan' : photoMatch.possibleMatch && !supportsMarkVerification
              ? 'Possible match highlighted on the scan' : 'Visible-mark candidate highlighted on the scan'}
            style={[styles.matchBox, {
              left: `${Math.max(0, Math.min(100, reportedBox.x * 100))}%`,
              top: `${Math.max(0, Math.min(100, reportedBox.y * 100))}%`,
              width: `${Math.max(0, Math.min(100, reportedBox.width * 100))}%`,
              height: `${Math.max(0, Math.min(100, reportedBox.height * 100))}%`,
            }]} /> : null}
        </View> : null}
        {busy || trackBusy ? <ActivityIndicator accessibilityLabel="Analyzing image" /> : null}
        <Action label={busy ? 'Analyzing...' : replayFile ? 'Analyze test photo' : mode === 'scene' ? 'Capture scene' : 'Scan for item'}
          onPress={scan} disabled={busy || activeTrack || selectingMark || !scanReady || (!replayFile && !cameraReady)} />
        {!replayFile && mode === 'item' && !visualReady && !onlineVision ? <Action label={autoScan ? 'Stop guided scanning' : 'Start guided scanning'} onPress={toggleAutoScan} disabled={activeTrack || selectingMark || !scanReady || !cameraReady} secondary /> : null}
        {canConfirm ? (
          <View style={styles.row}>
            <Action label="Yes, found it" onPress={confirm} style={styles.flex} />
            <Action label="No, scan again" onPress={reject} secondary style={styles.flex} />
          </View>
        ) : null}
        {confirmed ? (
          <View style={styles.group}>
            <Text style={styles.body}>Found it. Optionally save where you found it for next time.</Text>
            {readyToTrack ? <Action label="Start tracking" onPress={() => { void startTracking(); }} /> : null}
            {replayFile && activeTrack && tracking.current && tracking.current.index < tracking.current.frames.length
              ? <Action label="Analyze next frame" onPress={() => { if (tracking.current) void analyzeTrackingFrame(tracking.current); }}
                disabled={trackBusy} /> : null}
            {!replayFile && activeTrack ? <Action label="Stop tracking" secondary onPress={() => {
              if (tracking.current) loseTrack(tracking.current);
            }} /> : null}
            {trackView?.phase === 'lost' && trackView.lastSighting ? <Action label="Talk about last sighting" secondary onPress={() => {
              const sighting = trackView.lastSighting;
              if (sighting) router.push({ pathname: '/assistant', params: { cameraSightingToken: handOffCameraTrackingSighting(sighting) } });
            }} /> : null}
            <TextInput
              accessibilityLabel="Location hint"
              placeholder="For example, by the door"
              value={locationHint}
              onChangeText={setLocationHint}
              style={styles.input}
            />
            <Action label="Save location hint" onPress={saveHint} />
            <Action label="Done" onPress={() => router.back()} secondary />
          </View>
        ) : null}
        {mode === 'scene' && detections.length ? <Text style={styles.hint}>Model found {detections.length} possible objects.</Text> : null}
        {mode === 'item' ? <SpeechToTextButton label="Speak yes, no, or cancel" onTranscript={onVoiceCommand} /> : null}
        <Action label="Cancel and go back" onPress={() => router.back()} secondary />
      </ScrollView>
    </View>
  );
}

function Action({ label, onPress, secondary, disabled, style }: {
  label: string; onPress: () => void; secondary?: boolean; disabled?: boolean; style?: object;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled}
      style={[styles.action, secondary && styles.secondary, disabled && styles.disabled, style]}>
      <Text style={[styles.actionText, secondary && styles.secondaryText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.text },
  camera: { flex: 1 },
  panelScroll: { position: 'absolute', left: 10, right: 10, bottom: 10, maxHeight: '70%', backgroundColor: palette.background, borderRadius: 14 },
  panel: { padding: 16, gap: 12 },
  title: { color: palette.text, fontSize: 24, fontWeight: '800' },
  body: { color: palette.text, fontSize: 17, lineHeight: 25 },
  hint: { color: palette.mutedText, fontSize: 15, lineHeight: 22 },
  group: { gap: 10 },
  preview: { position: 'relative', width: '100%', overflow: 'hidden', borderRadius: 10 },
  previewImage: { width: '100%' },
  matchBox: { position: 'absolute', borderWidth: 3, borderColor: '#FFCA64', backgroundColor: '#FFCA6433' },
  row: { flexDirection: 'row', gap: 8 },
  flex: { flex: 1 },
  action: { minHeight: 52, borderRadius: 10, padding: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.primary },
  secondary: { backgroundColor: palette.surfaceMuted, borderWidth: 1, borderColor: palette.border },
  disabled: { opacity: 0.5 },
  actionText: { color: '#FFFFFF', textAlign: 'center', fontWeight: '700', fontSize: 16 },
  secondaryText: { color: palette.primary },
  input: { minHeight: 50, borderWidth: 1, borderColor: palette.border, borderRadius: 10, padding: 12, fontSize: 16, color: palette.text },
  permission: { flex: 1, padding: 24, justifyContent: 'center', gap: 16, backgroundColor: palette.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
