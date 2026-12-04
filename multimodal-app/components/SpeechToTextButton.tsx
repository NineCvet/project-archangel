import {
  addEventListener, isRecognitionAvailable, startListening, stopListening,
} from '@ascendtis/react-native-voice-to-text';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { palette } from '@/components/archangel/theme';
import { getAssistantSettings, getProfilePreferences, getSpeechEngineSettings, type SpeechEngineSettings } from '@/lib/database';
import { createWhisperRecorder, isWhisperReady, transcribePcm } from '@/lib/offlineSpeech';
import { transcribeOnline } from '@/lib/onlineSpeech';
import { markActivePhase } from '@/lib/experimentLog';

type Props = { onTranscript: (value: string) => void; label?: string; autoStartKey?: number;
  beforeListening?: () => Promise<void>; onListeningChange?: (value: boolean) => void;
  onTranscriptionStart?: () => void;
  onError?: (message: string) => void };

const retrySpeech = 'I could not make out that speech. Try speaking again, or type your reply.';
const deniedSpeech = 'Microphone permission was denied. Type your reply instead.';

export function SpeechToTextButton({ onTranscript, label = 'Speak request', autoStartKey = 0,
  beforeListening, onListeningChange, onTranscriptionStart, onError }: Props) {
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState('');
  const [error, setError] = useState('');
  const [engine, setEngine] = useState<SpeechEngineSettings['input']>('android');
  const [transcribing, setTranscribing] = useState(false);
  const inFlight = useRef(false);
  const attemptActive = useRef(false);
  const permissionPending = useRef(false);
  const focused = useRef(false);
  const engineRef = useRef<SpeechEngineSettings['input']>('android');
  const recorderRef = useRef<Awaited<ReturnType<typeof createWhisperRecorder>> | null>(null);
  const chunksRef = useRef<Float32Array[]>([]);
  const callback = useRef(onTranscript);
  callback.current = onTranscript;
  const errorCallback = useRef(onError);
  errorCallback.current = onError;
  const reportError = useCallback((message: string) => {
    if (!focused.current || !attemptActive.current) return;
    attemptActive.current = false;
    setListening(false);
    setPartial('');
    setError(message);
    void markActivePhase('speech_error', { engine: engineRef.current });
    errorCallback.current?.(message);
  }, []);

  useEffect(() => { onListeningChange?.(listening); }, [listening, onListeningChange]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    focused.current = true;
    void getSpeechEngineSettings().then((settings) => {
      if (focused.current) { engineRef.current = settings.input; setEngine(settings.input); }
    }).catch(() => undefined);
    const start = addEventListener('onSpeechStart', () => {
      if (focused.current && attemptActive.current && engineRef.current === 'android') {
        setListening(true);
        void markActivePhase('speech_started', { engine: 'android' });
      }
    });
    const end = addEventListener('onSpeechEnd', () => {
      if (focused.current && attemptActive.current && engineRef.current === 'android') {
        setListening(false);
        void markActivePhase('speech_ended', { engine: 'android' });
      }
    });
    const partialResult = addEventListener('onSpeechPartialResults', (event) => {
      if (focused.current && attemptActive.current && engineRef.current === 'android' &&
          typeof event?.value === 'string') setPartial(event.value);
    });
    const result = addEventListener('onSpeechResults', (event) => {
      if (!focused.current || !attemptActive.current || engineRef.current !== 'android') return;
      const transcript = typeof event?.value === 'string' ? event.value.trim() : '';
      if (!transcript) { reportError(retrySpeech); return; }
      attemptActive.current = false;
      setListening(false);
      setPartial('');
      void markActivePhase('transcript_ready', { engine: 'android' });
      callback.current(transcript);
    });
    const failure = addEventListener('onSpeechError', (event) => {
      if (engineRef.current !== 'android') return;
      reportError(event?.message === 'Insufficient permissions' ? deniedSpeech : retrySpeech);
    });
    const appState = AppState.addEventListener('change', (state) => {
      // Android's permission prompt can briefly pause this activity.
      if (state === 'active' || permissionPending.current) return;
      attemptActive.current = false;
      void stopListening().catch(() => undefined);
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder) { void recorder.handle.stop().catch(() => undefined); recorder.dispose(); }
      chunksRef.current = [];
      setListening(false);
    });
    return () => {
      focused.current = false;
      attemptActive.current = false;
      start.remove(); end.remove(); partialResult.remove(); result.remove(); failure.remove();
      appState.remove();
      void stopListening().catch(() => undefined);
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder) { void recorder.handle.stop().catch(() => undefined); recorder.dispose(); }
      chunksRef.current = [];
      setListening(false);
    };
  }, [reportError]));

  useEffect(() => {
    if (!autoStartKey || Platform.OS !== 'android') return;
    const timer = setTimeout(() => { if (focused.current && !inFlight.current && !listening) void beginListening(); }, 900);
    return () => clearTimeout(timer);
    // Each new key requests one listening turn. Listening state changes must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartKey]);

  async function beginListening() {
    if (inFlight.current || !focused.current || AppState.currentState !== 'active' || Platform.OS !== 'android') return;
    inFlight.current = true;
    attemptActive.current = true;
    setError('');
    try {
      await beforeListening?.();
      if (!attemptActive.current || AppState.currentState !== 'active') return;
      permissionPending.current = true;
      const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      permissionPending.current = false;
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) throw new Error(deniedSpeech);
      if (!attemptActive.current || AppState.currentState !== 'active') return;
      setPartial('');
      if (engineRef.current !== 'android') {
        if (engineRef.current === 'whisper' && !(await isWhisperReady()))
          throw new Error('Download the Whisper speech model in Settings, or choose Android speech.');
        if (engineRef.current === 'online') {
          const [settings, profile] = await Promise.all([getAssistantSettings(), getProfilePreferences()]);
          if (profile.ageBand === 'child') throw new Error('Online transcription is unavailable for child profiles.');
          if (!/^https:\/\//i.test(settings.serverUrl) || !settings.accessCode)
            throw new Error('Set up a private HTTPS server in Settings before choosing online transcription.');
        }
        chunksRef.current = [];
        const recorder = await createWhisperRecorder((samples) => { chunksRef.current.push(samples); }, () => {
          const failed = recorderRef.current;
          recorderRef.current = null;
          chunksRef.current = [];
          if (failed) {
            failed.dispose();
            void failed.handle.stop().catch(() => undefined).then(() => reportError(retrySpeech));
          }
        });
        if (!attemptActive.current) { recorder.dispose(); return; }
        recorderRef.current = recorder;
        await recorder.handle.start();
        if (recorderRef.current !== recorder) return;
        void markActivePhase('microphone_ready', { engine: engineRef.current });
      } else {
        if (!(await isRecognitionAvailable())) throw new Error('Android speech recognition is unavailable. Choose Whisper in Settings or type your reply.');
        if (!attemptActive.current) return;
        await startListening();
        void markActivePhase('microphone_ready', { engine: 'android' });
      }
      if (attemptActive.current) setListening(true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Speech recognition failed. Type your reply instead.';
      if (recorderRef.current) {
        const recorder = recorderRef.current;
        recorderRef.current = null;
        await recorder.handle.stop().catch(() => undefined);
        recorder.dispose();
      }
      reportError(message);
    } finally {
      permissionPending.current = false;
      inFlight.current = false;
    }
  }

  async function toggle() {
    if (inFlight.current || !focused.current || Platform.OS !== 'android') return;
    if (!listening) return beginListening();
    inFlight.current = true;
    try {
      if (engineRef.current !== 'android') {
        const recorder = recorderRef.current;
        recorderRef.current = null;
        try { await recorder?.handle.stop(); }
        finally { recorder?.dispose(); setListening(false); }
        if (!attemptActive.current) return;
        setTranscribing(true);
        const chunks = chunksRef.current;
        chunksRef.current = [];
        const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const samples = new Float32Array(length);
        let offset = 0;
        for (const chunk of chunks) { samples.set(chunk, offset); offset += chunk.length; }
        void markActivePhase('speech_ended', { engine: engineRef.current, durationMs: Math.round(length / 16) });
        onTranscriptionStart?.();
        const transcript = engineRef.current === 'online' ? await transcribeOnline(samples) : { text: await transcribePcm(samples) };
        if (transcript.text || transcript.usage) {
          void markActivePhase('transcript_ready', { engine: engineRef.current, ...(transcript.usage || {}) });
        }
        if (!transcript.text) throw new Error(retrySpeech);
        if (focused.current && attemptActive.current) {
          attemptActive.current = false;
          callback.current(transcript.text);
        }
      } else { await stopListening(); setListening(false); }
    }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not stop listening.';
      reportError(message);
    } finally { setTranscribing(false); inFlight.current = false; }
  }

  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={transcribing ? 'Transcribing speech' : listening ? engine !== 'android' ? 'Finish speaking and transcribe' : 'Stop listening' : label}
        accessibilityLiveRegion={transcribing ? 'polite' : undefined}
        onPress={toggle}
        disabled={Platform.OS !== 'android' || transcribing}
        style={[styles.button, Platform.OS !== 'android' && styles.disabled]}>
        <Text style={styles.buttonText}>{transcribing ? 'Transcribing…' : listening ? engine !== 'android' ? 'Done speaking' : 'Stop listening' : label}</Text>
      </Pressable>
      {engine !== 'android' && listening ? <Text style={styles.hint}>Take your time. Tap Done speaking when you finish. Online turns are limited to 45 seconds.</Text> : null}
      {partial ? <Text accessibilityLiveRegion="polite" style={styles.hint}>Hearing: {partial}</Text> : null}
      {error ? <Text accessibilityLiveRegion="assertive" style={styles.error}>{error}</Text> : null}
      {Platform.OS !== 'android' ? <Text style={styles.hint}>Voice input is currently Android only.</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  button: {
    minHeight: 56, borderRadius: 10, backgroundColor: palette.primary,
    paddingHorizontal: 18, justifyContent: 'center', alignItems: 'center',
  },
  disabled: { opacity: 0.5 },
  buttonText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  hint: { color: palette.mutedText, fontSize: 14 },
  error: { color: '#9D2330', fontSize: 14 },
});
