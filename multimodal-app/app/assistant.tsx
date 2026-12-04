import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { SpeechToTextButton } from '@/components/SpeechToTextButton';
import { ActionButton } from '@/components/archangel/ActionButton';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { answerCameraTrackingQuestion, answerOffline, isWalkingSafetyQuestion, parseAssistantControl, takeCameraTrackingSighting,
  type AssistantContext, type CameraTrackingSighting } from '@/lib/assistantLogic';
import { experimentVariant, isNativeQaReplayBuild } from '@/lib/buildVariant';
import { getAssistantSettings, getMemoryItems, getModelSelections, getProfilePreferences, getRoomScans, getRooms,
  getSpeechEngineSettings, type AssistantSettings, type ProfilePreferences, type SpeechEngineSettings } from '@/lib/database';
import { markActivePhase } from '@/lib/experimentLog';
import { runLocalAgent } from '@/lib/localAgent';
import { answerWithLocalModel, isOfflineModelReady, localModels, type LocalModelId } from '@/lib/localLlm';
import { isAndroidReplayEnabled } from '@/lib/photoReplay';
import { selectRelevantRecords } from '@/lib/promptRegistry';
import { speak, stopSpeaking } from '@/lib/speech';

type ReplySource = 'offline' | 'local-model' | 'local-agent' | 'model-error' | 'online' | 'online-error' | 'control';
type Turn = { role: 'user'; text: string } | { role: 'assistant'; text: string; source: ReplySource };
const emptyContext: AssistantContext = { items: [], rooms: [], scans: [] };

export default function AssistantScreen() {
  const router = useRouter();
  const { cameraSightingToken } = useLocalSearchParams<{ cameraSightingToken?: string }>();
  const [cameraSighting, setCameraSighting] = useState<CameraTrackingSighting>();
  const [context, setContext] = useState<AssistantContext>(emptyContext);
  const [settings, setSettings] = useState<AssistantSettings>({ mode: 'offline', serverUrl: '', accessCode: '', model: 'gpt-6-luna' });
  const [profile, setProfile] = useState<ProfilePreferences>({ ageBand: 'adult', detail: 'balanced',
    vocabulary: 'standard', speakingRate: 0.86 });
  const [modelReady, setModelReady] = useState(false);
  const [modelId, setModelId] = useState<LocalModelId>('qwen3');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [replayingAudio, setReplayingAudio] = useState(false);
  const [listening, setListening] = useState(false);
  const [speechInput, setSpeechInput] = useState<SpeechEngineSettings['input']>('android');
  const [autoStartKey, setAutoStartKey] = useState(0);
  const [autoContinue, setAutoContinue] = useState(true);
  const [thinking, setThinking] = useState(false);
  const [status, setStatus] = useState('Tap Talk and ask a question.');
  const [suggestedItem, setSuggestedItem] = useState('');
  const [suggestedRoom, setSuggestedRoom] = useState('');
  const active = useRef(false);
  const recoverySpeechVersion = useRef(0);
  const architecture = experimentVariant.architecture;
  const textModelEnabled = experimentVariant.id === 'BASE' || architecture === 'llm' ||
    architecture === 'combo' || architecture === 'agent' || architecture === 'agent-verified' ||
    experimentVariant.id === 'V3' || experimentVariant.id === 'V4';
  const onlineActive = settings.mode === 'online' && profile.ageBand !== 'child' &&
    (experimentVariant.id === 'BASE' || experimentVariant.id === 'O1');
  const autoRef = useRef(autoContinue);
  autoRef.current = autoContinue;
  const stopConversationSpeech = useCallback(() => {
    recoverySpeechVersion.current++;
    return stopSpeaking();
  }, []);
  const speakConversationCue = useCallback((message: string, onStart?: () => void) => {
    const version = ++recoverySpeechVersion.current;
    void AccessibilityInfo.isScreenReaderEnabled().then((screenReaderEnabled) => {
      if (active.current && version === recoverySpeechVersion.current && AppState.currentState === 'active' &&
          !screenReaderEnabled) speak(message, undefined, { measure: false, onStart });
    }).catch(() => undefined);
  }, []);
  const handleSpeechError = useCallback((message: string) => {
    setStatus('');
    speakConversationCue(message);
  }, [speakConversationCue]);
  const handleTranscriptionStart = useCallback(() => {
    speakConversationCue('Checking…', () => { void markActivePhase('processing_cue_started'); });
  }, [speakConversationCue]);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (!active.current || state === 'active') return;
      void stopConversationSpeech();
      setAutoStartKey(0);
      setStatus('Tap Talk when you want to reply.');
    });
    return () => listener.remove();
  }, [stopConversationSpeech]);

  useEffect(() => {
    const sighting = takeCameraTrackingSighting(cameraSightingToken);
    if (sighting) setCameraSighting(sighting);
  }, [cameraSightingToken]);

  useFocusEffect(useCallback(() => {
    active.current = true;
    getSpeechEngineSettings().then((engines) => { if (active.current) setSpeechInput(engines.input); }).catch(() => undefined);
    Promise.all([getMemoryItems(), getRooms(), getRoomScans(), getAssistantSettings(), getModelSelections(), getProfilePreferences()])
      .then(async ([items, rooms, scans, config, selection, preferences]) => {
        if (!active.current) return;
        setContext({ items, rooms, scans });
        setSettings(config);
        setProfile(preferences);
        setModelId(selection.conversation);
        const ready = await isOfflineModelReady(selection.conversation);
        if (active.current) setModelReady(ready);
      }).catch(() => { if (active.current) setStatus('Saved items are unavailable. You can still type a question.'); });
    return () => { active.current = false; void stopConversationSpeech(); };
  }, [stopConversationSpeech]));

  async function ask(raw: string, source: 'typed' | 'transcript' = 'typed') {
    const question = raw.trim();
    if (!question || busy) return;
    void markActivePhase('request_start', { source });
    void stopConversationSpeech();
    setDraft('');
    setBusy(true);
    setStatus('Thinking about your question…');
    setTurns((current) => [...current, { role: 'user', text: question }]);
    const control = parseAssistantControl(question);
    if (control === 'pause') {
      autoRef.current = false;
      setAutoContinue(false);
      void markActivePhase('assistant_control', { action: 'pause', source });
      finishReply('Okay. I will wait until you tap Talk now.', 'control');
      return;
    }
    if (control === 'scan' && suggestedItem) {
      setBusy(false);
      void markActivePhase('assistant_control', { action: 'scan', source, itemName: suggestedItem });
      router.push({ pathname: '/find', params: { request: suggestedItem } });
      return;
    }
    if (control === 'room' && suggestedRoom) {
      setBusy(false);
      router.push({ pathname: '/room-view', params: { roomId: suggestedRoom } });
      return;
    }
    if (isWalkingSafetyQuestion(question)) {
      setSuggestedItem('');
      setSuggestedRoom('');
      finishReply(answerOffline(question, context, profile).text);
      return;
    }
    const cameraReply = answerCameraTrackingQuestion(question, cameraSighting);
    if (cameraReply) {
      setSuggestedItem(cameraReply.itemName || '');
      setSuggestedRoom('');
      finishReply(cameraReply.text);
      return;
    }
    try {
      if (onlineActive) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), settings.model === 'ollama' ? 70_000 : 55_000);
        try {
          const chosen = selectRelevantRecords(question, context);
          await markActivePhase('inference_start', { backend: 'online', model: settings.model });
          const response = await fetch(`${settings.serverUrl}/assistant`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.accessCode}` },
            body: JSON.stringify({ message: question, history: turns.slice(-4).map(({ role, text }) => ({ role, text })),
              model: settings.model,
              ageBand: profile.ageBand, detail: profile.detail, vocabulary: profile.vocabulary,
              context: { rooms: chosen.rooms.map((room) => ({ name: room.name, description: room.description })),
                items: chosen.items.map((item) => ({ name: item.name, room: context.rooms.find((room) => room.id === item.roomId)?.name,
                  likelyZone: item.likelyZone, notes: item.notes })) } }),
            signal: controller.signal,
          });
          const result = await response.json();
          if (!response.ok || typeof result.reply !== 'string') throw new Error(result.error || 'Online assistant unavailable.');
          if (result.usage) await markActivePhase('server_response', result.usage);
          await markActivePhase('inference_end', { backend: 'online' });
          finishReply(result.reply, 'online');
        } finally { clearTimeout(timeout); }
      } else {
        const modelAvailable = modelReady && textModelEnabled;
        const reply = answerOffline(question, context, { ...profile, modelAvailable });
        setSuggestedItem(reply.itemName || '');
        setSuggestedRoom(reply.roomId || '');
        const useAgent = architecture === 'agent' || architecture === 'agent-verified';
        const useModel = modelAvailable && reply.kind !== 'current-view' && (useAgent || reply.kind !== 'saved-record');
        if (useModel) {
          setStatus('Reasoning on this phone. This can take a little while…');
          try {
            if (useAgent) {
              const agentReply = await runLocalAgent(question, context, turns, modelId, profile,
                architecture === 'agent-verified');
              setSuggestedItem(agentReply.itemName || '');
              setSuggestedRoom(agentReply.roomId || '');
              finishReply(agentReply.text, 'local-agent');
            } else {
              finishReply(await answerWithLocalModel(question, context, turns, modelId, profile,
                { thinking }), 'local-model');
            }
          } catch {
            finishReply(`${reply.text} The offline model could not answer this time.`, 'model-error');
          }
        } else finishReply(reply.text);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Connection failed.';
      finishReply(`Online conversation is unavailable: ${message} Switch to Offline in Settings to use the on-device assistant.`, 'online-error');
    }
  }

  function finishReply(reply: string, source: ReplySource = 'offline') {
    if (!active.current) return;
    setTurns((current) => [...current, { role: 'assistant', text: reply, source }]);
    setBusy(false);
    if (AppState.currentState !== 'active') {
      setStatus('Tap Talk when you want to reply.');
      return;
    }
    setStatus('Speaking. You can read the reply below.');
    void markActivePhase('answer_ready');
    speak(reply, () => {
      if (!active.current || AppState.currentState !== 'active') return;
      if (autoRef.current) {
        setStatus('Your turn. The microphone is opening; speak when ready.');
        setAutoStartKey((value) => value + 1);
      } else setStatus('Tap Talk when you want to reply.');
    });
  }

  async function replayAudio() {
    if (!isNativeQaReplayBuild || busy || listening || replayingAudio) return;
    setReplayingAudio(true);
    try {
      await stopConversationSpeech();
      const { replayWhisperFixture } = await import('@/lib/voiceReplay');
      const transcript = await replayWhisperFixture();
      if (active.current) {
        await markActivePhase('transcript_ready', { engine: 'whisper', input: 'fixture' });
        await ask(transcript, 'transcript');
      }
    } catch (error) {
      if (active.current) setStatus(error instanceof Error ? error.message : 'The test audio could not be replayed.');
    } finally {
      setReplayingAudio(false);
    }
  }

  return <Screen title="Talk to Archangel" subtitle="Ask about saved items or rooms. Speak or type, then continue the conversation." onBack={() => router.back()} followContent>
    <View style={styles.modeCard}>
      <Text style={styles.mode}>{onlineActive ? 'Online conversation' : modelReady && textModelEnabled ? `Offline · ${localModels[modelId].name}` : 'Offline saved memories'}</Text>
      <Text style={styles.modeNote}>{onlineActive
        ? `Uses your configured private server. ${speechInput === 'whisper' ? 'Whisper hears you offline on this phone.' :
          speechInput === 'online' ? 'Online transcription sends one spoken turn to your private server.' : 'Android handles speech recognition.'}`
        : modelReady && textModelEnabled ? `${localModels[modelId].name} runs on this phone without a server. Answers may take longer and should be checked against saved scans.`
          : textModelEnabled ? 'Saved items work now. Download the offline reasoning model in Settings for open-ended conversation.'
            : 'Ask about saved items and room scans. Open the camera to test this build’s visual method.'}</Text>
      {!modelReady && textModelEnabled && !onlineActive ? <ActionButton label="Set up offline model" icon="download" variant="secondary"
        onPress={() => router.push('/(tabs)/settings')} /> : null}
    </View>
    <View style={styles.chat}>
      {turns.length ? turns.map((turn, index) => <View key={index} style={[styles.bubble, turn.role === 'user' && styles.userBubble]}>
        <Text style={styles.bubbleLabel}>{turn.role === 'user' ? 'You' : 'Archangel'}</Text>
        <Text testID={(__DEV__ || isAndroidReplayEnabled()) && turn.role === 'assistant' ? `archangel-assistant-reply-${index}-${turn.source}` : undefined}
          style={styles.bubbleText}>{turn.text}</Text>
      </View>) : <Text style={styles.prompt}>{cameraSighting
        ? 'Ask “Where was it last seen?” to review the tracking result.'
        : 'Try “Where is my Stanley Cup?” or “What scans are saved for Bedroom?”'}</Text>}
    </View>
    <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
    {modelReady && (modelId === 'qwen3' || modelId === 'qwen17') && experimentVariant.architecture === 'llm'
      ? <Pressable accessibilityRole="button" accessibilityState={{ selected: thinking }}
        onPress={() => setThinking((value) => !value)} style={styles.toggle}>
        <Text style={styles.toggleText}>Reasoning tokens: {thinking ? 'On (128 token budget)' : 'Off (faster)'}</Text>
      </Pressable> : null}
    {busy ? <ActivityIndicator color={palette.primary} accessibilityLabel="Thinking" /> : null}
    <SpeechToTextButton label="Talk now" onTranscript={(value) => { void ask(value, 'transcript'); }}
      autoStartKey={autoStartKey} beforeListening={stopConversationSpeech} onListeningChange={setListening}
      onTranscriptionStart={handleTranscriptionStart}
      onError={handleSpeechError} />
    <Text style={styles.help}>{listening
      ? speechInput !== 'android' ? 'Listening. Take your time, then tap Done speaking to send.' : 'Listening. Speak naturally, then pause to send.'
      : speechInput !== 'android' ? 'The microphone opens after each reply. Tap Done speaking when you finish, or type below.'
        : 'The microphone opens again after each spoken reply. You can also type below.'}</Text>
    <TextInput accessibilityLabel="Type a reply" placeholder="Type your question or reply"
      placeholderTextColor={palette.mutedText} value={draft} onChangeText={setDraft}
      onSubmitEditing={() => { void ask(draft); }} returnKeyType="send" style={styles.input} />
    <ActionButton label="Send typed reply" icon="send" onPress={() => { void ask(draft); }} disabled={busy || !draft.trim()} />
    <Pressable accessibilityRole="button" onPress={() => setAutoContinue((value) => !value)} style={styles.toggle}>
      <Text style={styles.toggleText}>{autoContinue ? 'Pause automatic listening' : 'Resume automatic listening'}</Text>
    </Pressable>
    <View style={styles.quickActions}>
      {isNativeQaReplayBuild ? <ActionButton label={replayingAudio ? 'Replaying test audio' : 'Replay test audio'}
        icon="mic" variant="secondary" disabled={busy || listening || replayingAudio}
        onPress={() => void replayAudio()} /> : null}
      {suggestedItem ? <ActionButton label={`Scan for ${suggestedItem}`} icon="center-focus-strong" variant="secondary"
        onPress={() => router.push({ pathname: '/find', params: { request: suggestedItem } })} /> : null}
      {suggestedRoom ? <ActionButton label="Open saved room" icon="meeting-room" variant="secondary"
        onPress={() => router.push({ pathname: '/room-view', params: { roomId: suggestedRoom } })} /> : null}
      <ActionButton label="Open Rooms and scans" icon="meeting-room" variant="secondary"
        onPress={() => router.push('/(tabs)/rooms')} />
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  modeCard: { padding: 14, borderRadius: 14, backgroundColor: palette.surfaceMuted, gap: 4 },
  mode: { color: palette.primary, fontWeight: '800', fontSize: 17 },
  modeNote: { color: palette.mutedText, fontSize: 14, lineHeight: 20 },
  chat: { gap: 10, minHeight: 90 },
  prompt: { color: palette.mutedText, fontSize: 16, lineHeight: 24 },
  bubble: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 14, padding: 14, gap: 4 },
  userBubble: { backgroundColor: palette.surfaceMuted },
  bubbleLabel: { color: palette.primary, fontWeight: '800', fontSize: 13 },
  bubbleText: { color: palette.text, fontSize: 16, lineHeight: 24 },
  status: { color: palette.primary, fontSize: 15, fontWeight: '700' },
  help: { color: palette.mutedText, fontSize: 14, lineHeight: 20 },
  input: { borderColor: palette.border, borderWidth: 1, borderRadius: 12, backgroundColor: palette.surface,
    color: palette.text, paddingHorizontal: 14, minHeight: 54, fontSize: 16 },
  toggle: { alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  toggleText: { color: palette.primary, fontSize: 15, fontWeight: '700' },
  quickActions: { gap: 10 },
});
