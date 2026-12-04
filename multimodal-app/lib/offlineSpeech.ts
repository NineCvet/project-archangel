import * as FileSystem from 'expo-file-system';
import type { PcmLiveStreamHandle } from 'react-native-sherpa-onnx/audio';
import type { createStreamingTTS } from 'react-native-sherpa-onnx/tts';
import type { WhisperContext } from 'whisper.rn/index';
import { isNativeQaReplayBuild } from './buildVariant';
import { markActivePhase } from './experimentLog';
import { encodeWhisperPcm16 } from './whisperPcm';
import { cleanWhisperTranscript } from './whisperTranscript';

const root = `${FileSystem.documentDirectory}speech-models/`;
const whisperFile = `${root}ggml-tiny.en-q8_0.bin`;
const sherpaFolder = `${root}vits-piper-en_US-amy-medium/`;
const sherpaArchive = `${root}vits-piper-en_US-amy-medium.tar.bz2`;
const whisperBytes = 43550795;
const sherpaBytes = 67223746;
const whisperUrl = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en-q8_0.bin?download=true';
const sherpaUrl = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-amy-medium.tar.bz2';

export async function isWhisperReady(): Promise<boolean> {
  const info = await FileSystem.getInfoAsync(whisperFile);
  return info.exists && !info.isDirectory && info.size === whisperBytes;
}

export async function isSherpaReady(): Promise<boolean> {
  const files = await Promise.all(['en_US-amy-medium.onnx', 'tokens.txt', 'espeak-ng-data/en_dict']
    .map((name) => FileSystem.getInfoAsync(`${sherpaFolder}${name}`)));
  return files.every((info) => info.exists && !info.isDirectory && info.size > 0);
}

async function download(url: string, path: string, bytes: number, onProgress: (value: number) => void) {
  await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  const partial = `${path}.part`;
  await FileSystem.deleteAsync(partial, { idempotent: true });
  const task = FileSystem.createDownloadResumable(url, partial, {}, (progress) => {
    onProgress(Math.min(0.99, progress.totalBytesWritten / bytes));
  });
  const result = await task.downloadAsync();
  if (!result || result.status !== 200) throw new Error('Download failed. Check Wi-Fi and try again.');
  const info = await FileSystem.getInfoAsync(partial);
  if (!info.exists || info.isDirectory || info.size !== bytes) {
    await FileSystem.deleteAsync(partial, { idempotent: true });
    throw new Error('The downloaded model was incomplete. Please retry.');
  }
  await FileSystem.deleteAsync(path, { idempotent: true });
  await FileSystem.moveAsync({ from: partial, to: path });
}

export async function downloadWhisper(onProgress: (value: number) => void) {
  if (await isWhisperReady()) { onProgress(1); return; }
  await download(whisperUrl, whisperFile, whisperBytes, onProgress);
  onProgress(1);
}

export async function downloadSherpa(onProgress: (value: number) => void) {
  if (await isSherpaReady()) { onProgress(1); return; }
  await download(sherpaUrl, sherpaArchive, sherpaBytes, (value) => onProgress(value * 0.75));
  const { extractArchive } = await import('react-native-sherpa-onnx/extraction');
  const result = await extractArchive({ modelId: 'vits-piper-en_US-amy-medium',
    archivePath: sherpaArchive.replace(/^file:\/\//, ''), format: 'tar.bz2', fileSize: sherpaBytes },
    root.replace(/^file:\/\//, ''), { force: true, showNotificationsEnabled: false,
      onProgress: (event) => onProgress(0.75 + event.percent / 400) });
  if (!result.success || !(await isSherpaReady())) throw new Error('The voice model could not be unpacked. Please retry.');
  await FileSystem.deleteAsync(sherpaArchive, { idempotent: true });
  onProgress(1);
}

let whisperContext: Promise<WhisperContext> | null = null;
async function getWhisper(): Promise<WhisperContext> {
  if (!(await isWhisperReady())) throw new Error('Download the Whisper speech model in Settings first.');
  if (!whisperContext) whisperContext = import('whisper.rn/index')
    .then(({ initWhisper }) => initWhisper({ filePath: whisperFile, useGpu: false }))
    .catch((error) => { whisperContext = null; throw error; });
  return whisperContext;
}

export async function transcribePcm(samples: Float32Array, source: 'microphone' | 'fixture' = 'microphone'): Promise<string> {
  if (isNativeQaReplayBuild) {
    let peak = 0;
    let sumSquares = 0;
    let aboveNoise = 0;
    for (const sample of samples) {
      const amplitude = Math.abs(sample);
      peak = Math.max(peak, amplitude);
      sumSquares += sample * sample;
      if (amplitude >= 0.001) aboveNoise++;
    }
    void markActivePhase('whisper_input_pcm', {
      source, samples: samples.length, peak,
      rms: Math.sqrt(sumSquares / Math.max(1, samples.length)), samplesAboveMinus60Dbfs: aboveNoise,
    }).catch(() => undefined);
  }
  if (samples.length < 8000) throw new Error('I did not hear enough speech. Hold Talk longer and try again.');
  const context = await getWhisper();
  // whisper.rn 0.7.4's native transcribeData decodes signed little-endian PCM16.
  const { promise } = context.transcribeData(encodeWhisperPcm16(samples), { language: 'en', maxThreads: 4 });
  const result = await promise;
  return cleanWhisperTranscript(result.result);
}

export async function createWhisperRecorder(onSamples: (samples: Float32Array) => void, onError: (message: string) => void):
  Promise<{ handle: PcmLiveStreamHandle; dispose: () => void }> {
  const { createPcmLiveStream } = await import('react-native-sherpa-onnx/audio');
  const recorder = createPcmLiveStream({ sampleRate: 16000, channelCount: 1, bufferSizeFrames: 1600 });
  const offData = recorder.onData((samples) => onSamples(samples));
  const offError = recorder.onError(onError);
  return { handle: recorder, dispose: () => { offData(); offError(); } };
}

type SherpaEngine = Awaited<ReturnType<typeof createStreamingTTS>>;
let sherpaEngine: Promise<SherpaEngine> | null = null;
async function getSherpa(): Promise<SherpaEngine> {
  if (!(await isSherpaReady())) throw new Error('Download the Sherpa voice in Settings first.');
  if (!sherpaEngine) sherpaEngine = import('react-native-sherpa-onnx/tts')
    .then(({ createStreamingTTS }) => createStreamingTTS({
      modelPath: { type: 'file', path: sherpaFolder.replace(/^file:\/\//, '') }, modelType: 'vits', numThreads: 2,
    }))
    .catch((error) => { sherpaEngine = null; throw error; });
  return sherpaEngine;
}

let stopCurrent: (() => Promise<void>) | null = null;
export async function stopSherpaSpeech() {
  const stop = stopCurrent;
  stopCurrent = null;
  if (stop) await stop().catch(() => undefined);
}

export async function speakWithSherpa(message: string, speed: number, isCurrent: () => boolean,
  onFirstAudio?: () => void): Promise<void> {
  const engine = await getSherpa();
  if (!isCurrent()) return;
  await stopSherpaSpeech();
  const { sampleRate } = await engine.getModelInfo();
  await engine.startPcmPlayer(sampleRate, 1);
  let write = Promise.resolve();
  let samplesWritten = 0;
  let startedAt = 0;
  let firstChunkWritten = false;
  let controller: Awaited<ReturnType<SherpaEngine['generateSpeechStream']>> | null = null;
  let settle: (() => void) | null = null;
  let fail: ((error: Error) => void) | null = null;
  const finished = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
  const stop = async () => {
    if (controller) await controller.cancel().catch(() => undefined);
    await engine.stopPcmPlayer().catch(() => undefined);
    settle?.();
  };
  stopCurrent = stop;
  try {
    controller = await engine.generateSpeechStream(message, { speed }, {
      onChunk: (chunk) => {
        if (!isCurrent()) return;
        if (!startedAt) startedAt = Date.now();
        samplesWritten += chunk.samples.length;
        write = write.then(async () => {
          await engine.writePcmChunk(chunk.samples);
          if (!firstChunkWritten) { firstChunkWritten = true; onFirstAudio?.(); }
        });
      },
      onEnd: () => {
        void write.then(async () => {
          const remaining = Math.max(0, startedAt + samplesWritten / sampleRate * 1000 + 250 - Date.now());
          await new Promise((resolve) => setTimeout(resolve, remaining));
          settle?.();
        }).catch((error) => fail?.(error instanceof Error ? error : new Error('Voice playback failed.')));
      },
      onError: (event) => fail?.(new Error(event.message)),
    });
    await finished;
  } finally {
    if (stopCurrent === stop) stopCurrent = null;
    await engine.stopPcmPlayer().catch(() => undefined);
  }
}

