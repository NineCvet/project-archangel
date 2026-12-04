import * as Speech from 'expo-speech';
import { getSpeechEngineSettings, getSpeechSettings } from './database';
import { markActivePhase } from './experimentLog';

let speechVersion = 0;
let speechActive = false;
let voicePromise: Promise<{ voice?: string; rate: number }> | null = null;
let offlineSpeechPromise: Promise<typeof import('./offlineSpeech')> | null = null;

function loadOfflineSpeech() {
  if (!offlineSpeechPromise) offlineSpeechPromise = import('./offlineSpeech').catch((error) => {
    offlineSpeechPromise = null;
    throw error;
  });
  return offlineSpeechPromise;
}

function stopSherpaIfLoaded(): Promise<void> {
  return offlineSpeechPromise?.then(({ stopSherpaSpeech }) => stopSherpaSpeech()).catch(() => undefined)
    ?? Promise.resolve();
}

async function preferredVoice() {
  if (!voicePromise) voicePromise = Promise.all([Speech.getAvailableVoicesAsync(), getSpeechSettings()]).then(([voices, settings]) => {
    const english = voices.filter((voice) => voice.language.toLowerCase().startsWith('en'));
    const selected = voices.find((voice) => voice.identifier === settings.voice);
    return { voice: (selected || english.find((voice) => voice.quality === Speech.VoiceQuality.Enhanced) || english[0])?.identifier,
      rate: settings.rate };
  }).catch(() => ({ voice: undefined, rate: 0.86 }));
  return voicePromise;
}

export function refreshSpeechSettings() { voicePromise = null; }

export function speak(message: string, onDone?: () => void,
  { measure = true, onStart }: { measure?: boolean; onStart?: () => void } = {}) {
  if (speechActive) void markActivePhase('speech_interrupted');
  speechActive = false;
  const version = ++speechVersion;
  let audioStarted = false;
  const started = () => {
    if (version !== speechVersion || audioStarted) return;
    audioStarted = true;
    if (measure) {
      speechActive = true;
      void markActivePhase('first_audio');
    }
    onStart?.();
  };
  const finished = (phase: 'speech_end' | 'speech_error') => {
    if (version !== speechVersion) return;
    if (audioStarted && speechActive) void markActivePhase(phase);
    speechActive = false;
    onDone?.();
  };
  void Promise.all([Speech.stop(), preferredVoice(), getSpeechEngineSettings(), stopSherpaIfLoaded()]).then(async ([, { voice, rate }, engines]) => {
    if (version !== speechVersion) return;
    if (engines.output === 'sherpa') {
      try {
        const { speakWithSherpa } = await loadOfflineSpeech();
        await speakWithSherpa(message, rate, () => version === speechVersion, started);
        finished('speech_end');
        return;
      } catch {
        // Keep spoken guidance available if the optional model fails to load.
      }
    }
    if (version !== speechVersion) return;
    Speech.speak(message, {
      language: 'en-US', voice, rate, pitch: 1,
      onStart: started,
      onDone: () => finished('speech_end'),
      onError: () => finished('speech_error'),
    });
  }).catch(() => finished('speech_error'));
}

export async function stopSpeaking() {
  if (speechActive) void markActivePhase('speech_interrupted');
  speechActive = false;
  speechVersion++;
  await Promise.all([Speech.stop().catch(() => undefined), stopSherpaIfLoaded()]);
}
