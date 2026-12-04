import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { NativeModules, Platform } from 'react-native';

import { getAssistantSettings, getModelSelections, getProfilePreferences, getSpeechEngineSettings } from './database';
import { experimentVariant, isNativeQaReplayBuild, requiredLocalModelIds } from './buildVariant';
import { csvCell, firstAnswerAudioTiming } from './experimentMetrics';
import type { TrialOutcome } from './experimentMetrics';
import { localModels } from './modelCatalog';
import { PROMPT_REGISTRY_VERSION } from './promptRegistry';

export const EXPERIMENT_EXPORT_VERSION = 3;

export type RunDetails = Record<string, string | number | boolean | null>;
export type ExperimentTask = 'item' | 'conversation' | 'room';
export type ExperimentEvent = {
  phase: string;
  elapsedMs: number;
  at: string;
  details?: RunDetails;
};
export type DeviceMetrics = {
  model?: string;
  manufacturer?: string;
  androidSdk?: number;
  pssKb?: number;
  nativeHeapBytes?: number;
  availableRamBytes?: number;
  totalRamBytes?: number;
  freeStorageBytes?: number;
  apkBytes?: number;
  installedAppBytes?: number;
  appDataBytes?: number;
  appCacheBytes?: number;
  networkRxBytes?: number;
  networkTxBytes?: number;
  batteryPercent?: number;
  thermalStatus?: number;
};
export type PeakMetrics = { samples: number; peakPssKb: number; peakNativeHeapBytes: number };
export type ExperimentRun = {
  schemaVersion: number;
  id: string;
  task: ExperimentTask;
  scenarioId: string;
  expected: string;
  startedAt: string;
  finishedAt?: string;
  status: 'active' | 'finished';
  manifest: {
    appVersion: string;
    buildId: string;
    variant: string;
    platform: string;
    osVersion: string;
    model?: { conversation: string; camera: string };
    speech?: { input: string; output: string };
    assistantMode?: string;
    explanation?: { ageBand: string; detail: string; vocabulary: string; speakingRate: number };
    promptRegistryVersion: string;
    promptId?: string;
    promptHash?: string;
    modelFiles: { modelId: string; name: string; bytes: number; url: string; sha256?: string }[];
  };
  startMetrics?: DeviceMetrics;
  endMetrics?: DeviceMetrics;
  peakMetrics?: PeakMetrics;
  metricsSampling: 'full' | 'partial_after_restart' | 'unavailable';
  events: ExperimentEvent[];
  outcome?: TrialOutcome;
};
export type StartRunInput = {
  task: ExperimentTask;
  scenarioId: string;
  expected?: string;
  promptId?: string;
  promptHash?: string;
};

type NativeExperimentMetrics = {
  getSnapshot(): Promise<DeviceMetrics>;
  startSampling(): Promise<void>;
  stopSampling(): Promise<PeakMetrics>;
};

const nativeMetrics: NativeExperimentMetrics | undefined =
  Platform.OS === 'android' ? NativeModules.ArchangelExperimentMetrics as NativeExperimentMetrics | undefined : undefined;
const root = `${FileSystem.documentDirectory ?? ''}archangel-experiments/`;
const runsDirectory = `${root}runs/`;
const activeFile = `${root}active.txt`;
let active: ExperimentRun | null = null;
let activeStartedMono = 0;
let samplingActive = false;
let writeTail: Promise<void> = Promise.resolve();

function runFile(id: string) { return `${runsDirectory}${id}.json`; }
function elapsed(): number {
  if (!active) return 0;
  return Math.max(0, Math.round(activeStartedMono
    ? performance.now() - activeStartedMono
    : Date.now() - Date.parse(active.startedAt)));
}
function enqueueWrite(action: () => Promise<void>): Promise<void> {
  const next = writeTail.catch(() => undefined).then(action);
  writeTail = next;
  return next;
}
async function ensureDirectories() {
  if (!FileSystem.documentDirectory) throw new Error('Local experiment storage is unavailable.');
  const info = await FileSystem.getInfoAsync(runsDirectory);
  if (!info.exists) await FileSystem.makeDirectoryAsync(runsDirectory, { intermediates: true });
}
async function persist(run: ExperimentRun) {
  await enqueueWrite(async () => {
    await ensureDirectories();
    await FileSystem.writeAsStringAsync(runFile(run.id), JSON.stringify(run));
  });
}
async function snapshot(): Promise<DeviceMetrics | undefined> {
  if (!nativeMetrics) return undefined;
  try { return await nativeMetrics.getSnapshot(); } catch { return undefined; }
}

export async function getActiveRun(): Promise<ExperimentRun | null> {
  if (active) return active;
  await writeTail.catch(() => undefined);
  try {
    const id = (await FileSystem.readAsStringAsync(activeFile)).trim();
    const candidate = JSON.parse(await FileSystem.readAsStringAsync(runFile(id))) as ExperimentRun;
    if (candidate.status !== 'active') return null;
    active = candidate;
    activeStartedMono = 0; // A process restart invalidates the earlier monotonic clock origin.
    if (nativeMetrics) {
      try {
        await nativeMetrics.startSampling();
        samplingActive = true;
        candidate.metricsSampling = 'partial_after_restart';
        candidate.events.push({ phase: 'process_resumed', elapsedMs: elapsed(), at: new Date().toISOString() });
        await persist(candidate);
      } catch { candidate.metricsSampling = 'unavailable'; }
    }
    return active;
  } catch { return null; }
}

export async function startRun(input: StartRunInput): Promise<ExperimentRun> {
  if (await getActiveRun()) throw new Error('Finish the current trial before starting another.');
  const scenarioId = input.scenarioId.trim();
  if (!scenarioId) throw new Error('Enter a scenario ID to compare the same task across builds.');
  const id = `run_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const startedAt = new Date().toISOString();
  const config = Constants.expoConfig;
  const extra = config?.extra as Record<string, unknown> | undefined;
  const [modelResult, speechResult, assistantResult, profileResult, startMetrics] = await Promise.all([
    getModelSelections().catch(() => undefined),
    getSpeechEngineSettings().catch(() => undefined),
    getAssistantSettings().catch(() => undefined),
    getProfilePreferences().catch(() => undefined),
    snapshot(),
  ]);
  const requiredModelIds = modelResult
    ? requiredLocalModelIds(experimentVariant, modelResult, assistantResult?.mode)
    : [];
  const modelFiles = modelResult
    ? requiredModelIds
      .flatMap((modelId) => {
        const spec = localModels[modelId as keyof typeof localModels];
        return spec?.files.map((file) => ({ modelId, ...file })) ?? [];
      })
    : [];
  let metricsSampling: ExperimentRun['metricsSampling'] = 'unavailable';
  if (nativeMetrics) {
    try { await nativeMetrics.startSampling(); samplingActive = true; metricsSampling = 'full'; }
    catch { samplingActive = false; }
  }
  const run: ExperimentRun = {
    schemaVersion: EXPERIMENT_EXPORT_VERSION,
    id,
    task: input.task,
    scenarioId,
    expected: input.expected?.trim() ?? '',
    startedAt,
    status: 'active',
    manifest: {
      appVersion: config?.version ?? 'unknown',
      buildId: String(extra?.buildId ?? config?.version ?? 'unknown'),
      variant: isNativeQaReplayBuild ? experimentVariant.id : String(extra?.experimentVariant ?? 'unlabeled'),
      platform: Platform.OS,
      osVersion: String(Platform.Version),
      model: modelResult ? {
        conversation: requiredModelIds.includes(modelResult.conversation) ? modelResult.conversation : 'none',
        camera: requiredModelIds.includes(modelResult.camera) ? modelResult.camera : 'detector',
      } : undefined,
      speech: speechResult,
      assistantMode: assistantResult?.mode,
      explanation: profileResult,
      promptRegistryVersion: PROMPT_REGISTRY_VERSION,
      promptId: input.promptId,
      promptHash: input.promptHash,
      modelFiles,
    },
    startMetrics,
    metricsSampling,
    events: [{ phase: 'trial_start', elapsedMs: 0, at: startedAt }],
  };
  await persist(run);
  await FileSystem.writeAsStringAsync(activeFile, id);
  active = run;
  activeStartedMono = performance.now();
  return run;
}

export async function markPhase(runId: string, phase: string, details?: RunDetails): Promise<void> {
  const run = await getActiveRun();
  if (!run || run.id !== runId) return;
  const event: ExperimentEvent = { phase, elapsedMs: elapsed(), at: new Date().toISOString(), ...(details ? { details } : {}) };
  run.events.push(event);
  // Snapshot the queued payload so later events cannot overwrite the order on disk.
  const json = JSON.stringify(run);
  await enqueueWrite(async () => {
    await ensureDirectories();
    await FileSystem.writeAsStringAsync(runFile(run.id), json);
  });
}

/** Log an instrumented phase only while a guided trial is active. Never blocks a model call. */
export async function markActivePhase(phase: string, details?: RunDetails): Promise<void> {
  const run = await getActiveRun();
  if (run) await markPhase(run.id, phase, details);
}

export async function finishRun(runId: string, outcome: TrialOutcome): Promise<ExperimentRun> {
  const run = await getActiveRun();
  if (!run || run.id !== runId) throw new Error('This trial is no longer active.');
  run.events.push({ phase: 'trial_end', elapsedMs: elapsed(), at: new Date().toISOString() });
  run.finishedAt = new Date().toISOString();
  run.status = 'finished';
  run.outcome = outcome;
  const [endMetrics, peakMetrics] = await Promise.all([
    snapshot(),
    samplingActive ? nativeMetrics?.stopSampling().catch(() => undefined) : undefined,
  ]);
  samplingActive = false;
  run.endMetrics = endMetrics;
  run.peakMetrics = peakMetrics;
  await persist(run);
  await FileSystem.deleteAsync(activeFile, { idempotent: true });
  active = null;
  activeStartedMono = 0;
  return run;
}

export async function getRuns(): Promise<ExperimentRun[]> {
  await writeTail.catch(() => undefined);
  await ensureDirectories();
  const names = (await FileSystem.readDirectoryAsync(runsDirectory)).filter((name) => name.endsWith('.json'));
  const settled = await Promise.all(names.map(async (name) => {
    try { return JSON.parse(await FileSystem.readAsStringAsync(`${runsDirectory}${name}`)) as ExperimentRun; }
    catch { return null; }
  }));
  return settled.filter((run): run is ExperimentRun => run !== null)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function createExportFile(format: 'jsonl' | 'csv'): Promise<string> {
  const runs = await getRuns();
  if (!runs.length) throw new Error('No trials to export yet.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const uri = `${root}archangel-trials-${stamp}.${format}`;
  let content: string;
  if (format === 'jsonl') {
    content = runs.map((run) => JSON.stringify(run)).join('\n') + '\n';
  } else {
    const columns = ['schemaVersion', 'id', 'task', 'scenarioId', 'expected', 'startedAt', 'finishedAt',
      'variant', 'buildId', 'appVersion', 'deviceModel', 'conversationModel', 'cameraModel',
      'speechInput', 'speechOutput', 'assistantMode', 'ageBand', 'explanationDetail',
      'vocabulary', 'speakingRate',
      'promptRegistryVersion', 'promptId', 'promptHash',
      'taskCompleted', 'targetPresent', 'found', 'quality', 'groundedness', 'clarity',
      'usefulNextStep', 'uncertainty', 'transcriptCorrect', 'answerCorrect', 'notes',
      'trialDurationMs', 'actionToFirstAnswerAudioMs', 'trialStartToFirstAnswerAudioMs',
      'firstAnswerSpeechDurationMs', 'trialStartToAnyAudioMs', 'firstTokenMs', 'inferenceMs',
      'serverProvider', 'serverModel',
      'serverLatencyMs', 'transcriptionLatencyMs', 'audioSeconds', 'transcriptionCostUsd',
      'inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningTokens',
      'estimatedCostUsd', 'metricsSampling', 'peakPssKb', 'startPssKb', 'endPssKb',
      'batteryStart', 'batteryEnd', 'thermalStart', 'thermalEnd', 'freeStorageStartBytes',
      'apkBytes', 'installedAppStartBytes', 'installedAppEndBytes', 'appDataStartBytes',
      'appDataEndBytes', 'appCacheStartBytes', 'appCacheEndBytes', 'networkRxBytes', 'networkTxBytes'];
    const rows = runs.map((run) => {
      const phase = (name: string) => run.events.find((event) => event.phase === name)?.elapsedMs;
      const duration = (a: string, b: string) => {
        const start = phase(a), end = phase(b);
        return start !== undefined && end !== undefined && end >= start ? end - start : '';
      };
      const serverEvents = run.events.filter((event) => event.phase === 'server_response');
      const usageEvents = serverEvents.length ? serverEvents : run.events.filter((event) => event.phase === 'inference_end');
      const firstUsage = usageEvents[0]?.details;
      const speechUsageEvents = run.events.filter((event) => event.phase === 'transcript_ready' &&
        event.details?.provider === 'openai');
      const sumUsage = (events: ExperimentEvent[], ...keys: string[]) => {
        const values = events.map((event) => keys.map((key) => event.details?.[key])
          .find((value): value is number => typeof value === 'number'))
          .filter((value): value is number => typeof value === 'number');
        return values.length ? values.reduce((total, value) => total + value, 0) : '';
      };
      const modelCost = sumUsage(usageEvents, 'estimatedCostUsd');
      const speechCost = sumUsage(speechUsageEvents, 'estimatedCostUsd');
      const totalCost = modelCost === '' && speechCost === '' ? '' :
        (modelCost === '' ? 0 : modelCost) + (speechCost === '' ? 0 : speechCost);
      const counterDelta = (key: 'networkRxBytes' | 'networkTxBytes') => {
        const start = run.startMetrics?.[key], end = run.endMetrics?.[key];
        return typeof start === 'number' && typeof end === 'number' && end >= start ? end - start : '';
      };
      const prompt = run.events.find((event) => event.phase === 'prompt_ready')?.details;
      const answerAudio = firstAnswerAudioTiming(run);
      return [run.schemaVersion, run.id, run.task, run.scenarioId, run.expected, run.startedAt, run.finishedAt,
        run.manifest.variant, run.manifest.buildId, run.manifest.appVersion, run.startMetrics?.model,
        run.manifest.model?.conversation, run.manifest.model?.camera,
        run.manifest.speech?.input, run.manifest.speech?.output, run.manifest.assistantMode,
        run.manifest.explanation?.ageBand, run.manifest.explanation?.detail,
        run.manifest.explanation?.vocabulary, run.manifest.explanation?.speakingRate,
        run.manifest.promptRegistryVersion,
        run.manifest.promptId ?? prompt?.promptId, run.manifest.promptHash ?? prompt?.promptHash,
        run.outcome?.taskCompleted, run.outcome?.targetPresent, run.outcome?.found, run.outcome?.quality,
        run.outcome?.groundedness, run.outcome?.clarity, run.outcome?.usefulNextStep,
        run.outcome?.uncertainty, run.outcome?.transcriptCorrect, run.outcome?.answerCorrect,
        run.outcome?.notes,
        duration('trial_start', 'trial_end'), answerAudio.actionToAudioMs,
        answerAudio.trialToAudioMs, answerAudio.speechDurationMs,
        duration('trial_start', 'first_audio'),
        duration('inference_start', 'first_token'), duration('inference_start', 'inference_end'),
        firstUsage?.provider, firstUsage?.model, sumUsage(usageEvents, 'latencyMs'),
        sumUsage(speechUsageEvents, 'latencyMs'), sumUsage(speechUsageEvents, 'audioSeconds'), speechCost,
        sumUsage(usageEvents, 'inputTokens', 'input_tokens'), sumUsage(usageEvents, 'outputTokens', 'output_tokens'),
        sumUsage(usageEvents, 'cachedInputTokens', 'cached_tokens'),
        sumUsage(usageEvents, 'reasoningTokens'), totalCost, run.metricsSampling,
        run.peakMetrics?.peakPssKb, run.startMetrics?.pssKb, run.endMetrics?.pssKb,
        run.startMetrics?.batteryPercent, run.endMetrics?.batteryPercent,
        run.startMetrics?.thermalStatus, run.endMetrics?.thermalStatus,
        run.startMetrics?.freeStorageBytes, run.startMetrics?.apkBytes ?? run.endMetrics?.apkBytes,
        run.startMetrics?.installedAppBytes, run.endMetrics?.installedAppBytes,
        run.startMetrics?.appDataBytes, run.endMetrics?.appDataBytes,
        run.startMetrics?.appCacheBytes, run.endMetrics?.appCacheBytes,
        counterDelta('networkRxBytes'), counterDelta('networkTxBytes')].map(csvCell).join(',');
    });
    content = [columns.map(csvCell).join(','), ...rows].join('\n') + '\n';
  }
  await FileSystem.writeAsStringAsync(uri, content);
  return uri;
}

export async function shareExport(format: 'jsonl' | 'csv'): Promise<string> {
  const uri = await createExportFile(format);
  if (!(await Sharing.isAvailableAsync())) throw new Error('The share sheet is unavailable on this device.');
  await Sharing.shareAsync(uri, { mimeType: format === 'csv' ? 'text/csv' : 'application/x-ndjson',
    dialogTitle: 'Share Archangel trial log' });
  return uri;
}
