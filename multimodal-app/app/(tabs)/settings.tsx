import React, { useEffect, useState } from 'react';
import Constants from 'expo-constants';
import * as Speech from 'expo-speech';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { EmptyState } from '@/components/archangel/EmptyState';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { clearAllSavedData, getActiveUser, getAssistantSettings, getSpeechSettings,
  getModelSelections, getSpeechEngineSettings, setAssistantSettings, setModelSelections, setSpeechSettings,
  setSpeechEngineSettings, getProfilePreferences, setProfilePreferences, listUserProfiles,
  createUserProfile, setActiveUserProfile, type AssistantSettings, type SpeechEngineSettings,
  type SpeechSettings, type ProfilePreferences, type OnlineModelId } from '@/lib/database';
import { experimentVariant, isExperimentBuild, requiredLocalModelIds } from '@/lib/buildVariant';
import { getRoomScanCapabilities } from '@/lib/roomScan';
import { downloadOfflineModel, isOfflineModelReady, localModels, removeOfflineModel,
  type LocalModelId, type VisualModelId } from '@/lib/localLlm';
import { refreshSpeechSettings, speak } from '@/lib/speech';
import { downloadSherpa, downloadWhisper, isSherpaReady, isWhisperReady } from '@/lib/offlineSpeech';
import type { RoomScanCapabilities, UserProfile } from '@/lib/types';

export default function SettingsScreen() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [profileName, setProfileName] = useState('');
  const [profilePrefs, setProfilePrefs] = useState<ProfilePreferences>({ ageBand: 'adult', detail: 'balanced',
    vocabulary: 'standard', speakingRate: 0.86 });
  const [capabilities, setCapabilities] = useState<RoomScanCapabilities | null>(null);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const [assistant, setAssistant] = useState<AssistantSettings>({ mode: 'offline', serverUrl: '', accessCode: '', model: 'gpt-6-luna' });
  const [showOnlineSetup, setShowOnlineSetup] = useState(false);
  const [modelChoice, setModelChoice] = useState<LocalModelId>(experimentVariant.conversationModel as LocalModelId);
  const [modelsReady, setModelsReady] = useState<Record<LocalModelId, boolean>>(
    Object.fromEntries((Object.keys(localModels) as LocalModelId[]).map((id) => [id, false])) as Record<LocalModelId, boolean>);
  const [selections, setSelections] = useState<{ conversation: LocalModelId; camera: VisualModelId }>(
    { conversation: experimentVariant.conversationModel as LocalModelId,
      camera: experimentVariant.cameraModel as VisualModelId });
  const [modelDownloading, setModelDownloading] = useState(false);
  const [modelProgress, setModelProgress] = useState(0);
  const [voices, setVoices] = useState<Speech.Voice[]>([]);
  const [speech, setSpeech] = useState<SpeechSettings>({ voice: '', rate: 0.86 });
  const [showVoices, setShowVoices] = useState(false);
  const [speechEngines, setSpeechEngines] = useState<SpeechEngineSettings>({ input: 'android', output: 'android' });
  const [whisperReady, setWhisperReady] = useState(false);
  const [sherpaReady, setSherpaReady] = useState(false);
  const [speechDownload, setSpeechDownload] = useState<'whisper' | 'sherpa' | null>(null);
  const [speechProgress, setSpeechProgress] = useState(0);

  useEffect(() => {
    getActiveUser().then(setUser).catch((cause) => {
      setError(cause instanceof Error ? cause.message : 'Could not load the local profile.');
    });
    listUserProfiles().then(setProfiles).catch(() => undefined);
    getProfilePreferences().then(setProfilePrefs).catch(() => undefined);
    getRoomScanCapabilities().then(setCapabilities).catch((cause) => {
      setError(cause instanceof Error ? cause.message : 'Could not check room scan support.');
    });
    getAssistantSettings().then(setAssistant).catch(() => undefined);
    getModelSelections().then((selection) => {
      setSelections(selection);
      const required = requiredLocalModelIds(experimentVariant, selection);
      setModelChoice((required[0] ?? selection.conversation) as LocalModelId);
    })
      .catch(() => undefined);
    Promise.all((Object.keys(localModels) as LocalModelId[]).map(async (id) => [id, await isOfflineModelReady(id)] as const))
      .then((entries) => setModelsReady(Object.fromEntries(entries) as Record<LocalModelId, boolean>))
      .catch(() => undefined);
    getSpeechSettings().then(setSpeech).catch(() => undefined);
    getSpeechEngineSettings().then(setSpeechEngines).catch(() => undefined);
    isWhisperReady().then(setWhisperReady).catch(() => undefined);
    isSherpaReady().then(setSherpaReady).catch(() => undefined);
    Speech.getAvailableVoicesAsync().then((available) => setVoices(available.filter((voice) =>
      voice.language.toLowerCase().startsWith('en')).sort((a, b) =>
      (b.quality === Speech.VoiceQuality.Enhanced ? 1 : 0) - (a.quality === Speech.VoiceQuality.Enhanced ? 1 : 0)).slice(0, 8)))
      .catch(() => undefined);
  }, []);

  async function saveSpeech(next: SpeechSettings) {
    try {
      await setSpeechSettings(next);
      setSpeech(next);
      setProfilePrefs((current) => ({ ...current, speakingRate: next.rate }));
      refreshSpeechSettings();
      speak('This is how Archangel will sound. You can choose a different voice or speed.');
    } catch (cause) { Alert.alert('Could not save voice', cause instanceof Error ? cause.message : 'Please try again.'); }
  }

  async function chooseSpeechEngine(next: SpeechEngineSettings) {
    if (next.input === 'whisper' && !whisperReady) {
      Alert.alert('Download Whisper first', 'Download the offline speech recognition model below.'); return;
    }
    if (next.output === 'sherpa' && !sherpaReady) {
      Alert.alert('Download Sherpa first', 'Download the offline voice model below.'); return;
    }
    if (next.input === 'online' && profilePrefs.ageBand === 'child') {
      Alert.alert('Online speech unavailable', 'Child profiles use on-device speech only.'); return;
    }
    if (next.input === 'online' && isExperimentBuild && experimentVariant.id !== 'O1') {
      Alert.alert('Use the online comparison build', 'This experiment keeps speech on the phone so model results stay comparable. Try GPT-Transcribe in Archangel or O1.'); return;
    }
    if (next.input === 'online' && (!/^https:\/\//i.test(assistant.serverUrl) || !assistant.accessCode)) {
      Alert.alert('Online setup needed', 'Set up and save your private HTTPS server above first.'); return;
    }
    try {
      await setSpeechEngineSettings(next);
      setSpeechEngines(next);
      if (next.output !== speechEngines.output) speak('This is the selected speaking voice.');
    } catch (cause) { Alert.alert('Could not save speech choice', cause instanceof Error ? cause.message : 'Please try again.'); }
  }

  async function getSpeechModel(id: 'whisper' | 'sherpa') {
    setSpeechDownload(id);
    setSpeechProgress(0);
    try {
      if (id === 'whisper') { await downloadWhisper(setSpeechProgress); setWhisperReady(true); }
      else { await downloadSherpa(setSpeechProgress); setSherpaReady(true); }
      Alert.alert('Speech model ready', id === 'whisper' ? 'You can now select Whisper for offline voice input.' : 'You can now select the Sherpa voice for offline spoken replies.');
    } catch (cause) {
      Alert.alert('Speech download failed', cause instanceof Error ? cause.message : 'Please retry on Wi-Fi.');
    } finally { setSpeechDownload(null); }
  }

  async function saveAssistant(mode: 'offline' | 'online') {
    if (mode === 'online' && isExperimentBuild && experimentVariant.id !== 'O1') {
      Alert.alert('Fixed offline experiment', 'Online inference is available in Archangel or the O1 comparison build.');
      return;
    }
    if (mode === 'online' && profilePrefs.ageBand === 'child') {
      Alert.alert('Online mode unavailable', 'Child profiles use on-device models only. A guardian can change the age range in Profile settings.');
      return;
    }
    if (mode === 'online' && (!/^https:\/\//i.test(assistant.serverUrl.trim()) || !assistant.accessCode.trim())) {
      Alert.alert('Online setup needed', 'Enter an HTTPS server address and its access code. The OpenAI API key stays on that server.');
      return;
    }
    try {
      const next = { ...assistant, mode };
      await setAssistantSettings(next);
      setAssistant(next);
      Alert.alert(mode === 'offline' ? 'Offline mode active' : 'Online mode active',
        mode === 'offline' ? 'The local reasoning model runs here once downloaded. Saved items are available either way.' : 'Archangel will use your private server for conversation.');
    } catch (cause) {
      Alert.alert('Could not save assistant mode', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  async function getOfflineModel() {
    setModelDownloading(true);
    setModelProgress(0);
    try {
      await downloadOfflineModel(modelChoice, setModelProgress);
      setModelsReady((current) => ({ ...current, [modelChoice]: true }));
      Alert.alert('Model ready', `${localModels[modelChoice].name} is ready to select.`);
    } catch (cause) {
      Alert.alert('Model download failed', cause instanceof Error ? cause.message : 'Please retry on Wi-Fi.');
    } finally { setModelDownloading(false); }
  }

  async function deleteOfflineModel() {
    try {
      await removeOfflineModel(modelChoice);
      setModelsReady((current) => ({ ...current, [modelChoice]: false }));
      if (!isExperimentBuild && (selections.conversation === modelChoice || selections.camera === modelChoice)) {
        const next = { conversation: selections.conversation === modelChoice ? 'qwen3' as const : selections.conversation,
          camera: selections.camera === modelChoice ? 'detector' as const : selections.camera };
        await setModelSelections(next);
        setSelections(next);
      }
      Alert.alert('Model removed', 'Saved items and rooms are still available.');
    } catch (cause) {
      Alert.alert('Could not remove model', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  async function selectModel(next: { conversation: LocalModelId; camera: VisualModelId }) {
    if (isExperimentBuild) {
      Alert.alert('Fixed experiment', 'This APK uses a fixed model pair for a fair comparison. Use the main Archangel app to choose models freely.');
      return;
    }
    if ((next.conversation !== selections.conversation && !modelsReady[next.conversation]) ||
      (next.camera !== 'detector' && next.camera !== selections.camera && !modelsReady[next.camera])) {
      Alert.alert('Download first', 'Download this model before selecting it.');
      return;
    }
    await setModelSelections(next);
    setSelections(next);
  }

  function confirmClear() {
    Alert.alert('Clear local data?', 'This deletes saved rooms, item memories, room scans, and their stored photos from this device.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear data', style: 'destructive', onPress: () => { void clearData(); } },
    ]);
  }

  async function clearData() {
    setClearing(true);
    try {
      await clearAllSavedData();
      setUser(await getActiveUser());
      setProfiles(await listUserProfiles());
      setProfilePrefs(await getProfilePreferences());
      setSpeech(await getSpeechSettings());
      refreshSpeechSettings();
      Alert.alert('Local data cleared', 'Saved rooms, items, scans, and photos were removed.');
    } catch (error) {
      Alert.alert('Could not clear all data', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setClearing(false);
    }
  }

  async function changeProfilePrefs(next: ProfilePreferences) {
    try {
      await setProfilePreferences(next);
      setProfilePrefs(next);
      if (next.speakingRate !== profilePrefs.speakingRate) {
        setSpeech((current) => ({ ...current, rate: next.speakingRate }));
        refreshSpeechSettings();
      }
      if (next.ageBand === 'child' && assistant.mode === 'online') {
        const offline = { ...assistant, mode: 'offline' as const };
        await setAssistantSettings(offline);
        setAssistant(offline);
      }
      if (next.ageBand === 'child' && speechEngines.input === 'online') {
        const localSpeech = { ...speechEngines, input: 'android' as const };
        await setSpeechEngineSettings(localSpeech);
        setSpeechEngines(localSpeech);
      }
    } catch (cause) {
      Alert.alert('Could not update profile', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  async function switchProfile(id: string) {
    try {
      await setActiveUserProfile(id);
      setUser(await getActiveUser());
      setProfiles(await listUserProfiles());
      const next = await getProfilePreferences();
      setProfilePrefs(next);
      setSpeech(await getSpeechSettings());
      refreshSpeechSettings();
      if (next.ageBand === 'child' && assistant.mode === 'online') {
        const offline = { ...assistant, mode: 'offline' as const };
        await setAssistantSettings(offline);
        setAssistant(offline);
      }
      if (next.ageBand === 'child' && speechEngines.input === 'online') {
        const localSpeech = { ...speechEngines, input: 'android' as const };
        await setSpeechEngineSettings(localSpeech);
        setSpeechEngines(localSpeech);
      }
    } catch (cause) {
      Alert.alert('Could not switch profile', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  async function addProfile() {
    try {
      const next = await createUserProfile(profileName, profilePrefs);
      setUser(next);
      setProfiles(await listUserProfiles());
      setSpeech(await getSpeechSettings());
      refreshSpeechSettings();
      setProfileName('');
      if (profilePrefs.ageBand === 'child' && assistant.mode === 'online') {
        const offline = { ...assistant, mode: 'offline' as const };
        await setAssistantSettings(offline);
        setAssistant(offline);
      }
      if (profilePrefs.ageBand === 'child' && speechEngines.input === 'online') {
        const localSpeech = { ...speechEngines, input: 'android' as const };
        await setSpeechEngineSettings(localSpeech);
        setSpeechEngines(localSpeech);
      }
      Alert.alert('Profile created', 'This profile has its own saved items, rooms, and scans.');
    } catch (cause) {
      Alert.alert('Could not create profile', cause instanceof Error ? cause.message : 'Please try again.');
    }
  }

  const fixedModelIds = requiredLocalModelIds(experimentVariant, selections) as LocalModelId[];
  const visibleModelIds = isExperimentBuild ? fixedModelIds : Object.keys(localModels) as LocalModelId[];

  return (
    <Screen title="Settings" subtitle="Voice, conversation, privacy, and room scanning.">
      {error ? <Text accessibilityLiveRegion="assertive" style={styles.error}>{error}</Text> : null}
      <View style={styles.card}>
        <Text style={styles.title}>Build</Text>
        <Text style={styles.value}>{experimentVariant.name} · {Constants.expoConfig?.version ?? 'Version unavailable'}</Text>
        <Text style={styles.detail}>{experimentVariant.hypothesis}</Text>
        <Text style={styles.detail}>Architecture: {experimentVariant.architecture}. Suggested RAM: {experimentVariant.minRamGb} GB.</Text>
        {isExperimentBuild ? <Text style={styles.detail}>This build has a fixed model selection. Test results are stored in this APK only.</Text> : null}
        {isExperimentBuild ? <Text style={styles.detail}>{fixedModelIds.length
          ? `Required local download${fixedModelIds.length === 1 ? '' : 's'}: ${fixedModelIds.map((id) => localModels[id].name).join(' and ')}.`
          : 'No local LLM or VLM download is needed for this build. Speech models remain optional.'}</Text> : null}
      </View>
      <View style={styles.card}>
        <Text style={styles.title}>Conversation mode</Text>
        <Text style={styles.value}>{assistant.mode === 'offline' ? 'Offline' : 'Online'}</Text>
        <Text style={styles.detail}>{isExperimentBuild && !fixedModelIds.length
          ? 'This build uses its detector, photo matcher, spatial scan, or private server as labeled above. Speech models are optional.'
          : 'Offline reasoning runs on this phone after a one-time model download. Online conversation sends your spoken text and saved item and room names to your private server.'}</Text>
        <ActionButton label="Use offline mode" icon="phone-android" variant={assistant.mode === 'offline' ? 'primary' : 'secondary'}
          onPress={() => { void saveAssistant('offline'); }} />
        {visibleModelIds.length ? <>
        <Text style={styles.title}>Choose a local model</Text>
        <Text style={styles.detail}>{isExperimentBuild
          ? 'Download only the model or models listed here for this experiment. They may miss or invent details.'
          : 'Download models on Wi-Fi, then choose which one answers conversations and which one checks camera photos. Visual models can describe objects but may miss or invent details.'}</Text>
        {visibleModelIds.map((id) => <ActionButton key={id}
          label={`${modelChoice === id ? '● ' : ''}${localModels[id].name} · ${modelsReady[id] ? 'Ready' : 'Download needed'}`}
          icon={localModels[id].kind === 'vlm' ? 'visibility' : 'psychology'}
          variant={modelChoice === id ? 'primary' : 'secondary'} onPress={() => setModelChoice(id)} />)}
        <Text style={styles.detail}>{localModels[modelChoice].description}</Text>
        {!modelsReady[modelChoice] ? <ActionButton label={modelDownloading ? `Downloading ${Math.round(modelProgress * 100)}%` : `Download ${localModels[modelChoice].name}`}
          icon="download" disabled={modelDownloading} onPress={() => { void getOfflineModel(); }} />
          : <ActionButton label="Remove offline model" icon="delete-outline" variant="secondary"
            onPress={() => { void deleteOfflineModel(); }} />}
        {!isExperimentBuild ? <ActionButton label={`Conversation: ${selections.conversation === modelChoice ? 'Selected' : `Use ${localModels[modelChoice].name}`}`}
          icon="chat" variant={selections.conversation === modelChoice ? 'primary' : 'secondary'}
          onPress={() => { void selectModel({ ...selections, conversation: modelChoice }); }} /> : null}
        {!isExperimentBuild && localModels[modelChoice].kind === 'vlm' ? <ActionButton
          label={`Camera: ${selections.camera === modelChoice ? 'Selected' : `Use ${localModels[modelChoice].name}`}`}
          icon="photo-camera" variant={selections.camera === modelChoice ? 'primary' : 'secondary'}
          onPress={() => { void selectModel({ ...selections, camera: modelChoice as VisualModelId }); }} /> : null}
        {!isExperimentBuild ? <ActionButton label={`Camera: ${selections.camera === 'detector' ? 'Fast detector selected' : 'Use fast detector'}`}
          icon="center-focus-strong" variant={selections.camera === 'detector' ? 'primary' : 'secondary'}
          onPress={() => { void selectModel({ ...selections, camera: 'detector' }); }} /> : null}
        </> : <Text style={styles.detail}>No local language or vision model is used in this experiment.</Text>}
        {(!isExperimentBuild || experimentVariant.id === 'O1') ? <>
        <ActionButton label={showOnlineSetup ? 'Hide online setup' : 'Set up optional online mode'} icon="cloud" variant="secondary"
          onPress={() => setShowOnlineSetup((value) => !value)} />
        {showOnlineSetup ? <View style={styles.setup}>
          <Text style={styles.detail}>Online mode needs an OpenAI API account or a PC running Ollama, plus your own private HTTPS server. Never enter an API key in this app.</Text>
          <Text style={styles.title}>Online model</Text>
          {([['gpt-6-luna', 'GPT-6 Luna · low cost'], ['gpt-6.1-terra', 'GPT-6.1 Terra · visual reasoning'],
            ['gpt-6.1-sol', 'GPT-6.1 Sol · complex turns'], ['ollama', 'Ollama · model on your PC']] as [OnlineModelId, string][])
            .map(([model, label]) => <ActionButton key={model} label={`${assistant.model === model ? '● ' : ''}${label}`}
              icon="cloud" variant={assistant.model === model ? 'primary' : 'secondary'}
              onPress={() => setAssistant((current) => ({ ...current, model }))} />)}
          <TextInput accessibilityLabel="Assistant server address" placeholder="https://your-server.example"
            placeholderTextColor={palette.mutedText} value={assistant.serverUrl}
            onChangeText={(serverUrl) => setAssistant((current) => ({ ...current, serverUrl }))}
            autoCapitalize="none" keyboardType="url" style={styles.input} />
          <TextInput accessibilityLabel="Server access code" placeholder="Server access code"
            placeholderTextColor={palette.mutedText} value={assistant.accessCode}
            onChangeText={(accessCode) => setAssistant((current) => ({ ...current, accessCode }))}
            secureTextEntry autoCapitalize="none" style={styles.input} />
          <ActionButton label="Use online conversation" icon="cloud-done" onPress={() => { void saveAssistant('online'); }} />
        </View> : null}
        </> : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Speech recognition</Text>
        <Text style={styles.detail}>Choose how Archangel hears you. This Whisper model recognizes English on this phone. Tap Talk, speak at your own pace, then tap Done speaking.</Text>
        <ActionButton label="Use Android speech" icon="mic" variant={speechEngines.input === 'android' ? 'primary' : 'secondary'}
          onPress={() => { void chooseSpeechEngine({ ...speechEngines, input: 'android' }); }} />
        <ActionButton label={`Use Whisper offline (English)${whisperReady ? ' · Ready' : ' · Download needed'}`} icon="mic-none"
          variant={speechEngines.input === 'whisper' ? 'primary' : 'secondary'}
          onPress={() => { void chooseSpeechEngine({ ...speechEngines, input: 'whisper' }); }} />
        {(!isExperimentBuild || experimentVariant.id === 'O1') ? <>
          <ActionButton label="Use GPT-Transcribe online (optional)" icon="cloud" variant={speechEngines.input === 'online' ? 'primary' : 'secondary'}
            onPress={() => { void chooseSpeechEngine({ ...speechEngines, input: 'online' }); }} />
          <Text style={styles.detail}>Online transcription sends one recorded speech turn to your private server. Keep Android or Whisper selected for fully offline use.</Text>
        </> : null}
        {!whisperReady ? <ActionButton label={speechDownload === 'whisper' ? `Downloading Whisper ${Math.round(speechProgress * 100)}%` : 'Download Whisper · 44 MB'}
          icon="download" disabled={speechDownload !== null} onPress={() => { void getSpeechModel('whisper'); }} /> : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Spoken replies</Text>
        <Text style={styles.detail}>Choose a voice for guidance and conversation. Sherpa ONNX uses a downloaded neural voice on this phone.</Text>
        <ActionButton label="Use Android voice" icon="volume-up" variant={speechEngines.output === 'android' ? 'primary' : 'secondary'}
          onPress={() => { void chooseSpeechEngine({ ...speechEngines, output: 'android' }); }} />
        <ActionButton label={`Use Sherpa voice offline${sherpaReady ? ' · Ready' : ' · Download needed'}`} icon="record-voice-over"
          variant={speechEngines.output === 'sherpa' ? 'primary' : 'secondary'}
          onPress={() => { void chooseSpeechEngine({ ...speechEngines, output: 'sherpa' }); }} />
        {!sherpaReady ? <ActionButton label={speechDownload === 'sherpa' ? `Preparing Sherpa ${Math.round(speechProgress * 100)}%` : 'Download Sherpa voice · 67 MB'}
          icon="download" disabled={speechDownload !== null} onPress={() => { void getSpeechModel('sherpa'); }} /> : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Spoken voice</Text>
        <Text style={styles.detail}>{speechEngines.output === 'sherpa' ? 'The Sherpa voice is selected above. Speed applies to both voices.' : 'Choose a voice installed on this phone. Enhanced voices may sound more natural; availability depends on Android speech settings.'}</Text>
        <Text style={styles.value}>{voices.find((voice) => voice.identifier === speech.voice)?.name || 'Automatic best available'}</Text>
        {speechEngines.output === 'android' ? <ActionButton label={showVoices ? 'Hide voice choices' : 'Choose a voice'} icon="record-voice-over" variant="secondary"
          onPress={() => setShowVoices((value) => !value)} /> : null}
        {showVoices ? <View style={styles.setup}>
          {voices.map((voice) => <ActionButton key={voice.identifier}
            label={`${voice.name}${voice.quality === Speech.VoiceQuality.Enhanced ? ' · Enhanced' : ''}`}
            icon="volume-up" variant="secondary" onPress={() => { void saveSpeech({ ...speech, voice: voice.identifier }); }} />)}
          {!voices.length ? <Text style={styles.detail}>No English voices were reported by Android. Install a voice in your phone&apos;s text-to-speech settings.</Text> : null}
        </View> : null}
        <Text style={styles.detail}>Speaking pace for {user?.name ?? 'this profile'}. This choice also applies to the Sherpa voice.</Text>
        <View style={styles.setup}>
          <ActionButton label="Slower voice" icon="slow-motion-video" variant={speech.rate === 0.75 ? 'primary' : 'secondary'}
            onPress={() => { void saveSpeech({ ...speech, rate: 0.75 }); }} />
          <ActionButton label="Normal voice" icon="speed" variant={speech.rate === 0.86 ? 'primary' : 'secondary'}
            onPress={() => { void saveSpeech({ ...speech, rate: 0.86 }); }} />
          <ActionButton label="Brisk voice" icon="speed" variant={speech.rate === 1.0 ? 'primary' : 'secondary'}
            onPress={() => { void saveSpeech({ ...speech, rate: 1.0 }); }} />
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Active Profile</Text>
        <Text style={styles.value}>{user?.name ?? 'Loading'}</Text>
        <Text style={styles.detail}>Choose age range, explanation detail, vocabulary, and speaking pace independently. The app never estimates age from a photo or voice. Saved memories and scans stay within this profile.</Text>
        <Text style={styles.title}>Age range</Text>
        {(['child', 'teen', 'adult', 'older'] as const).map((ageBand) => <ActionButton key={ageBand}
          label={`${profilePrefs.ageBand === ageBand ? '● ' : ''}${ageBand === 'older' ? 'Older adult' : ageBand[0].toUpperCase() + ageBand.slice(1)}`}
          icon="person-outline"
          variant={profilePrefs.ageBand === ageBand ? 'primary' : 'secondary'}
          onPress={() => { void changeProfilePrefs({ ...profilePrefs, ageBand }); }} />)}
        <Text style={styles.title}>Explanation detail</Text>
        {(['simple', 'balanced', 'detailed'] as const).map((detail) => <ActionButton key={detail}
          label={`${profilePrefs.detail === detail ? '● ' : ''}${detail[0].toUpperCase() + detail.slice(1)}`}
          icon="format-list-bulleted"
          variant={profilePrefs.detail === detail ? 'primary' : 'secondary'}
          onPress={() => { void changeProfilePrefs({ ...profilePrefs, detail }); }} />)}
        <Text style={styles.title}>Vocabulary</Text>
        {(['everyday', 'standard', 'technical'] as const).map((vocabulary) => <ActionButton key={vocabulary}
          label={`${profilePrefs.vocabulary === vocabulary ? '● ' : ''}${vocabulary[0].toUpperCase() + vocabulary.slice(1)} words`}
          icon="translate" variant={profilePrefs.vocabulary === vocabulary ? 'primary' : 'secondary'}
          onPress={() => { void changeProfilePrefs({ ...profilePrefs, vocabulary }); }} />)}
        <Text style={styles.title}>Profiles on this phone</Text>
        {profiles.map((profile) => <ActionButton key={profile.id} label={`${profile.active ? '● ' : ''}${profile.name}`}
          icon="switch-account"
          variant={profile.active ? 'primary' : 'secondary'} onPress={() => { void switchProfile(profile.id); }} />)}
        <TextInput accessibilityLabel="New profile name" placeholder="New profile name" placeholderTextColor={palette.mutedText}
          value={profileName} onChangeText={setProfileName} style={styles.input} maxLength={40} />
        <ActionButton label="Create separate profile" icon="person-add" variant="secondary" onPress={() => { void addProfile(); }} />
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Privacy</Text>
        <Text style={styles.detail}>
          Item memories, room scans, and photos are saved in local SQLite and app document storage.
        </Text>
        <ActionButton label={clearing ? 'Clearing data...' : 'Clear local data'} icon="delete-forever"
          variant="secondary" disabled={clearing} onPress={confirmClear} />
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>Room Scan Capability</Text>
        <Text style={styles.value}>
          {capabilities?.arAvailable ? 'ARCore ready' : 'Photo fallback active'}
        </Text>
        <Text style={styles.detail}>{capabilities?.reason ?? 'Checking device capability...'}</Text>
      </View>

      <EmptyState
        icon="construction"
        title="AR scan status"
        message="The app includes an Android ARCore scanner for estimated layouts. Unsupported devices and failed scans keep the photo fallback."
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  error: { color: '#9D2330', fontSize: 16 },
  card: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderRadius: 8,
    borderWidth: 1,
    padding: 16,
    gap: 6,
  },
  title: {
    color: palette.mutedText,
    fontSize: 14,
    fontWeight: '800',
  },
  value: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '900',
  },
  detail: {
    color: palette.text,
    fontSize: 15,
    lineHeight: 22,
  },
  setup: { gap: 10, marginTop: 6 },
  input: { minHeight: 52, backgroundColor: palette.surface, borderColor: palette.border,
    borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, color: palette.text, fontSize: 16 },
});
