import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { Image, StyleSheet, Text, TextInput, View } from 'react-native';

import { SpeechToTextButton } from '@/components/SpeechToTextButton';
import { ActionButton } from '@/components/archangel/ActionButton';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { experimentVariant, isNativeQaReplayBuild } from '@/lib/buildVariant';
import { getAssistantSettings, getMemoryItems, getModelSelections, getProfilePreferences, getRooms,
  type AssistantSettings, type ProfilePreferences } from '@/lib/database';
import { isOfflineModelReady, localModels, type VisualModelId } from '@/lib/localLlm';
import { canMatchSavedPhotos, getSavedPhotoReferences } from '@/lib/photoMatch';
import { loadPhotoReplay } from '@/lib/photoReplay';
import { isSpecificItemSearch, parseTarget, requestedItemName, resolveSavedItemMatches } from '@/lib/searchLogic';
import { speak } from '@/lib/speech';
import type { MemoryItem, Room } from '@/lib/types';

const ambiguousStanleyMessage = 'More than one saved Stanley item matches this wording. Enter its exact saved name to use its photo.';

export default function FindScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ request?: string }>();
  const [request, setRequest] = useState(typeof params.request === 'string' ? params.request : '');
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [error, setError] = useState('');
  const [loadingReplay, setLoadingReplay] = useState(false);
  const [visualModel, setVisualModel] = useState<VisualModelId>('detector');
  const [visualReady, setVisualReady] = useState(false);
  const [assistantSettings, setAssistantSettings] = useState<AssistantSettings>({ mode: 'offline', serverUrl: '', accessCode: '', model: 'gpt-6-luna' });
  const [profile, setProfile] = useState<ProfilePreferences>({ ageBand: 'adult', detail: 'balanced',
    vocabulary: 'standard', speakingRate: 0.86 });
  const onlineVision = assistantSettings.mode === 'online' && profile.ageBand !== 'child' &&
    (experimentVariant.id === 'BASE' || experimentVariant.id === 'O1');
  const target = useMemo(() => parseTarget(request), [request]);
  const itemName = useMemo(() => requestedItemName(request), [request]);
  const { matches, ambiguous } = useMemo(() => resolveSavedItemMatches(memories, itemName), [memories, itemName]);
  const memory = matches[0];
  const photoMatchReady = canMatchSavedPhotos() && getSavedPhotoReferences(memories, itemName).length > 0 &&
    (experimentVariant.id === 'D1' || (experimentVariant.id === 'BASE' && !onlineVision && (!target || isSpecificItemSearch(itemName, target))));
  const roomName = rooms.find((room) => room.id === memory?.roomId)?.name;

  useFocusEffect(useCallback(() => {
    let active = true;
    Promise.all([getMemoryItems(), getRooms()])
      .then(([items, savedRooms]) => { if (active) { setMemories(items); setRooms(savedRooms); } })
      .catch(() => { if (active) setError('Saved memories are unavailable. Camera search is still available.'); });
    Promise.all([getModelSelections(), getAssistantSettings(), getProfilePreferences()]).then(async ([{ camera }, settings, preferences]) => {
      if (!active) return;
      setVisualModel(camera);
      setVisualReady(camera !== 'detector' && await isOfflineModelReady(camera));
      setAssistantSettings(settings);
      setProfile(preferences);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []));

  function findItem() {
    if (ambiguous && experimentVariant.id === 'D1') {
      setError(ambiguousStanleyMessage);
      speak(ambiguousStanleyMessage);
      return;
    }
    if (visualModel !== 'detector' && !visualReady && !onlineVision && !photoMatchReady) {
      const message = `Download ${localModels[visualModel].name} in Settings before using this camera model.`;
      setError(message);
      speak(message);
      return;
    }
    if (!target && !visualReady && !onlineVision && !photoMatchReady) {
      const message = experimentVariant.id === 'D1'
        ? 'Save a clear reference photo of this item in Memory before using the photo matcher.' : memory
        ? 'Your saved location is shown below. The camera model cannot identify this item category.'
        : 'The camera model cannot identify that item. Try backpack, laptop, cup, phone, or another supported category.';
      setError(message);
      speak(message);
      return;
    }
    setError('');
    const scanName = memory && requestedItemName(memory.name) === itemName ? memory.name : itemName;
    router.push({ pathname: '/detect', params: { mode: 'item', target, itemName: scanName } });
  }

  async function replayRequestedItem() {
    if (!isNativeQaReplayBuild || loadingReplay || !itemName) return;
    setLoadingReplay(true);
    setError('');
    try {
      const replay = await loadPhotoReplay();
      if (replay.mode !== 'item' || requestedItemName(replay.request) !== itemName) {
        throw new Error('The staged scan must match the item you asked to find.');
      }
      router.push({ pathname: '/detect', params: { mode: 'item', target: target ?? '',
        itemName: memory?.name ?? itemName, replayFile: replay.file } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The staged scan could not open.');
    } finally {
      setLoadingReplay(false);
    }
  }

  return (
    <Screen title="Find an item" subtitle="Ask by voice or text, then scan with the rear camera." onBack={() => router.back()}>
      <View style={styles.card}>
        <Text style={styles.label}>What are you looking for?</Text>
        <TextInput
          accessibilityLabel="Item to find"
          placeholder="For example, where is my backpack?"
          placeholderTextColor={palette.mutedText}
          value={request}
          onChangeText={(value) => { setRequest(value); setError(''); }}
          returnKeyType="search"
          onSubmitEditing={findItem}
          style={styles.input}
        />
        <SpeechToTextButton onTranscript={(value) => { setRequest(value); setError(''); }} />
        {request && !target && !visualReady && !onlineVision && !photoMatchReady ? <Text style={styles.warning}>
          {experimentVariant.id === 'D1' ? 'Save a clear reference photo of this item in Memory to compare camera crops.' :
            'The fast detector cannot recognize this category. Choose and download a visual model in Settings to try a photo question.'}
        </Text> : null}
        {memory ? <View style={styles.memory}>
          {memory.imageUri ? <Image source={{ uri: memory.imageUri }} style={styles.memoryImage} accessibilityLabel={`Saved photo of ${memory.name}`} /> : null}
          <View style={styles.memoryBody}>
            <Text style={styles.memoryTitle}>Saved: {memory.name}</Text>
            {roomName ? <Text style={styles.hint}>Room: {roomName}</Text> : null}
            {memory.likelyZone ? <Text style={styles.hint}>Likely spot: {memory.likelyZone}</Text> : null}
            {memory.notes ? <Text style={styles.hint}>{memory.notes}</Text> : null}
            <Text style={styles.memoryCaveat}>Saved memory, not a current camera detection.</Text>
          </View>
        </View> : null}
        {ambiguous && !error ? <Text style={styles.note}>{ambiguousStanleyMessage}</Text> : null}
        {!ambiguous && (target === 'cup' || target === 'bottle') && isSpecificItemSearch(itemName, target) && !photoMatchReady && !visualReady && !onlineVision
          ? <Text style={styles.note}>The fast camera looks for a {target === 'cup' ? 'cup or bottle' : 'bottle'} shape. Save photos in Memory to compare a named item.</Text> : null}
        {error ? <Text accessibilityLiveRegion="assertive" style={styles.warning}>{error}</Text> : null}
        <ActionButton label={photoMatchReady ? `Compare camera with saved photos of ${itemName}` : onlineVision ? 'Open camera for private AI scan' : visualReady
          ? `Ask ${localModels[visualModel as Exclude<VisualModelId, 'detector'>].name} about photo`
          : target ? `Open camera to scan for ${target === 'bottle' ? itemName : target}` : 'Open camera to scan for item'} icon="center-focus-strong" onPress={findItem} />
        {isNativeQaReplayBuild && itemName ? <ActionButton label={`Replay scan for ${memory?.name ?? itemName}`} icon="image"
          variant="secondary" disabled={loadingReplay} onPress={() => void replayRequestedItem()} /> : null}
      </View>
      <View style={styles.card}>
        <Text style={styles.label}>Explore the scene</Text>
        <Text style={styles.body}>Hear a short summary of detected objects. It cannot tell whether a path is safe.</Text>
        <ActionButton label="Describe scene" icon="visibility" variant="secondary"
          onPress={() => router.push({ pathname: '/detect', params: { mode: 'scene' } })} />
      </View>
      <Text style={styles.note}>{onlineVision
        ? 'Only the photo you capture is sent to your configured private server. The photo is not saved automatically.'
        : 'Images are analyzed on this Android device. Speech recognition and offline availability depend on the selected speech engine.'}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12, backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 8 },
  label: { color: palette.text, fontSize: 20, fontWeight: '800' },
  input: { minHeight: 54, paddingHorizontal: 14, borderColor: palette.border, borderWidth: 1, borderRadius: 8, color: palette.text, fontSize: 17 },
  body: { color: palette.text, fontSize: 16, lineHeight: 24 },
  hint: { color: palette.success, fontSize: 16, lineHeight: 23 },
  warning: { color: palette.warning, fontSize: 16, lineHeight: 23 },
  note: { color: palette.mutedText, fontSize: 14, lineHeight: 21 },
  memory: { flexDirection: 'row', gap: 12, padding: 12, backgroundColor: palette.surfaceMuted, borderRadius: 12 },
  memoryImage: { width: 72, height: 72, borderRadius: 10 },
  memoryBody: { flex: 1, gap: 2 },
  memoryTitle: { color: palette.text, fontSize: 16, fontWeight: '800' },
  memoryCaveat: { color: palette.mutedText, fontSize: 13, marginTop: 4 },
});
