import { useFocusEffect, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '@/components/archangel/ActionButton';
import { Screen } from '@/components/archangel/Screen';
import { palette } from '@/components/archangel/theme';
import { experimentVariant, isNativeQaReplayBuild, requiredLocalModelIds } from '@/lib/buildVariant';
import { getAssistantSettings, getModelSelections } from '@/lib/database';
import {
  finishRun, getActiveRun, getRuns, markActivePhase, shareExport, startRun,
} from '@/lib/experimentLog';
import type { ExperimentRun, ExperimentTask } from '@/lib/experimentLog';
import { summarizeRuns } from '@/lib/experimentMetrics';
import type { TrialOutcome } from '@/lib/experimentMetrics';
import { isOfflineModelReady, localModels, type LocalModelId } from '@/lib/localLlm';
import { isAndroidReplayEnabled, loadPhotoReplay } from '@/lib/photoReplay';
import { parseTarget, requestedItemName } from '@/lib/searchLogic';

const tasks: { value: ExperimentTask; label: string; hint: string }[] = [
  { value: 'item', label: 'Find an item', hint: 'Try both visible and absent objects.' },
  { value: 'conversation', label: 'Conversation', hint: 'Ask a question and a follow-up.' },
  { value: 'room', label: 'Room scan', hint: 'Scan the same room across builds.' },
];

function Choice<T extends string | number | boolean>({ label, value, selected, onPress }: {
  label: string; value: T; selected: boolean; onPress: (value: T) => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }}
    onPress={() => onPress(value)} style={[styles.choice, selected && styles.choiceSelected]}>
    <Text style={[styles.choiceLabel, selected && styles.choiceLabelSelected]}>{label}</Text>
  </Pressable>;
}

function MetricChoice({ label, value, onChange }: {
  label: string; value: 0 | 1 | 2 | undefined; onChange: (value: 0 | 1 | 2) => void;
}) {
  return <View style={styles.field}>
    <Text style={styles.fieldLabel}>{label}</Text>
    <View style={styles.choices}>
      {([0, 1, 2] as const).map((score) =>
        <Choice key={score} label={['Poor', 'Okay', 'Good'][score]} value={score}
          selected={value === score} onPress={onChange} />)}
    </View>
  </View>;
}

function YesNo({ label, value, onChange }: {
  label: string; value: boolean | undefined; onChange: (value: boolean) => void;
}) {
  return <View style={styles.field}>
    <Text style={styles.fieldLabel}>{label}</Text>
    <View style={styles.choices}>
      <Choice label="Yes" value={true} selected={value === true} onPress={onChange} />
      <Choice label="No" value={false} selected={value === false} onPress={onChange} />
    </View>
  </View>;
}

function formatMs(value: number | null): string {
  return value === null ? '—' : `${(value / 1000).toFixed(1)} s`;
}

export default function TestLabScreen() {
  const router = useRouter();
  const [task, setTask] = useState<ExperimentTask>('item');
  const [scenarioId, setScenarioId] = useState('cup-visible-01');
  const [expected, setExpected] = useState('Stanley Cup');
  const [active, setActive] = useState<ExperimentRun | null>(null);
  const [runs, setRuns] = useState<ExperimentRun[]>([]);
  const [outcome, setOutcome] = useState<TrialOutcome>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [replayError, setReplayError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [current, history] = await Promise.all([getActiveRun(), getRuns()]);
      setActive(current);
      setRuns(history);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not load local trials.');
    }
  }, []);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  async function begin() {
    setBusy(true);
    setMessage('');
    try {
      if (experimentVariant.id !== 'BASE') {
        const [selection, assistant] = await Promise.all([getModelSelections(), getAssistantSettings()]);
        if (experimentVariant.id === 'O1' && assistant.mode !== 'online') {
          throw new Error('Set up the private server and choose online mode in Settings before an O1 trial.');
        }
        const required = requiredLocalModelIds(experimentVariant, selection, assistant.mode);
        for (const modelId of required) {
          if (!(await isOfflineModelReady(modelId as LocalModelId))) {
            throw new Error(`Download ${localModels[modelId as LocalModelId].name} in Settings before starting this trial.`);
          }
        }
      }
      const run = await startRun({ task, scenarioId, expected });
      setActive(run);
      setOutcome({});
      setMessage('Trial started. Open the task, then come back here to rate the result.');
      void refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not start the trial.');
    } finally { setBusy(false); }
  }

  function openTask() {
    if (!active) return;
    void markActivePhase('task_opened', { task: active.task });
    if (active.task === 'item') router.push('/find');
    else if (active.task === 'conversation') router.push('/assistant');
    else router.push('/(tabs)/rooms');
  }

  async function openPhotoReplay() {
    setBusy(true);
    setReplayError('');
    try {
      if (await getActiveRun()) throw new Error('Save the active trial before replaying a test photo.');
      const replay = await loadPhotoReplay();
      const itemName = requestedItemName(replay.request);
      if (replay.mode === 'item' && !itemName) throw new Error('Enter the name of the item to find.');
      router.push({ pathname: '/detect', params: {
        mode: replay.mode, target: parseTarget(replay.request) ?? '', itemName,
        replayFile: replay.file,
      } });
    } catch (error) {
      setReplayError(`Replay error: ${error instanceof Error ? error.message : 'Could not load test photo.'}`);
    } finally { setBusy(false); }
  }

  async function complete() {
    if (!active) return;
    if (outcome.taskCompleted === undefined ||
      (active.task === 'item' && (outcome.targetPresent === undefined || outcome.found === undefined))) {
      setMessage('Choose the task result and, for an item trial, whether the target was present and found.');
      return;
    }
    setBusy(true);
    try {
      await finishRun(active.id, outcome);
      setActive(null);
      setOutcome({});
      setMessage('Trial saved locally. Repeat this scenario in another build to compare.');
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the trial.');
    } finally { setBusy(false); }
  }

  async function exportFile(format: 'jsonl' | 'csv') {
    setBusy(true);
    setMessage('');
    try { await shareExport(format); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not export the trials.'); }
    finally { setBusy(false); }
  }

  const summary = summarizeRuns(runs);
  const currentTask = tasks.find((entry) => entry.value === (active?.task ?? task))!;
  const variant = isNativeQaReplayBuild ? experimentVariant.id
    : String((Constants.expoConfig?.extra as Record<string, unknown> | undefined)?.experimentVariant ?? 'BASE');

  return <Screen title="Test Lab" subtitle="Run the same task in each app version, then rate what happened. Results stay on this phone until you share them."
    onBack={() => router.back()}>
    <Text style={styles.build}>Build {variant} · app {Constants.expoConfig?.version ?? 'unknown'}</Text>
    {isAndroidReplayEnabled() && !active ? <>
      <ActionButton label="Replay test photo" icon="image" variant="secondary" disabled={busy}
        onPress={() => void openPhotoReplay()} />
      {replayError ? <Text testID="archangel-replay-setup-error" accessibilityLiveRegion="polite"
        style={styles.message}>{replayError}</Text> : null}
    </> : null}
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{active ? 'Trial in progress' : '1. Set up a trial'}</Text>
      {active ? <>
        <Text style={styles.detail}>Scenario: {active.scenarioId}</Text>
        <Text style={styles.detail}>Task: {currentTask.label}</Text>
        {active.expected ? <Text style={styles.detail}>Target or expected answer: {active.expected}</Text> : null}
        <Text style={styles.hint}>Device load: {active.metricsSampling === 'full' ? 'measuring' :
          active.metricsSampling === 'partial_after_restart' ? 'partial measurement after app restart' : 'unavailable'}</Text>
        <Text style={styles.hint}>Started {new Date(active.startedAt).toLocaleString()}</Text>
      </> : <>
        <Text style={styles.fieldLabel}>What are you testing?</Text>
        <View style={styles.choices}>{tasks.map((entry) =>
          <Choice key={entry.value} value={entry.value} label={entry.label} selected={task === entry.value}
            onPress={(next) => setTask(next)} />)}</View>
        <Text style={styles.hint}>{currentTask.hint}</Text>
        <Text style={styles.fieldLabel}>Scenario ID</Text>
        <TextInput accessibilityLabel="Scenario ID" value={scenarioId} onChangeText={setScenarioId}
          autoCapitalize="none" placeholder="e.g. cup-visible-01" style={styles.input} />
        <Text style={styles.hint}>Use the same ID when you repeat the setup in another APK.</Text>
        <Text style={styles.fieldLabel}>Target item or question (optional)</Text>
        <TextInput accessibilityLabel="Target item or question" value={expected} onChangeText={setExpected}
          placeholder="e.g. Stanley Cup" style={styles.input} />
        <ActionButton label="Start trial" icon="play-arrow" onPress={() => void begin()}
          disabled={busy} style={styles.largeButton} />
      </>}
    </View>

    {active ? <>
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>2. Use the app</Text>
        <Text style={styles.hint}>Tap below. Try the task normally, then return with Back. Timing and available device readings are logged automatically.</Text>
        <ActionButton label={`Open ${currentTask.label.toLowerCase()}`} icon="open-in-new" onPress={openTask} />
      </View>
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>3. Rate the result</Text>
        <Text style={styles.hint}>Good = correct and useful. Okay = partly useful. Poor = wrong or unusable. Rate only what you observed.</Text>
        {active.task === 'item' ? <>
          <YesNo label="Was the target actually in view?" value={outcome.targetPresent}
            onChange={(targetPresent) => setOutcome((old) => ({ ...old, targetPresent }))} />
          <YesNo label="Did the app correctly find it?" value={outcome.found}
            onChange={(found) => setOutcome((old) => ({ ...old, found }))} />
        </> : null}
        <YesNo label="Did you complete the task?" value={outcome.taskCompleted}
          onChange={(taskCompleted) => setOutcome((old) => ({ ...old, taskCompleted }))} />
        <MetricChoice label="Answer quality" value={outcome.quality}
          onChange={(quality) => setOutcome((old) => ({ ...old, quality }))} />
        <MetricChoice label="Based on visible or saved evidence?" value={outcome.groundedness}
          onChange={(groundedness) => setOutcome((old) => ({ ...old, groundedness }))} />
        <MetricChoice label="Easy to understand?" value={outcome.clarity}
          onChange={(clarity) => setOutcome((old) => ({ ...old, clarity }))} />
        <MetricChoice label="Useful next step?" value={outcome.usefulNextStep}
          onChange={(usefulNextStep) => setOutcome((old) => ({ ...old, usefulNextStep }))} />
        <MetricChoice label="Honest about uncertainty?" value={outcome.uncertainty}
          onChange={(uncertainty) => setOutcome((old) => ({ ...old, uncertainty }))} />
        <YesNo label="Was the spoken request transcribed correctly? (Leave blank if typed)"
          value={outcome.transcriptCorrect}
          onChange={(transcriptCorrect) => setOutcome((old) => ({ ...old, transcriptCorrect }))} />
        <YesNo label="Was the final answer factually correct?" value={outcome.answerCorrect}
          onChange={(answerCorrect) => setOutcome((old) => ({ ...old, answerCorrect }))} />
        <Text style={styles.fieldLabel}>Notes (optional)</Text>
        <TextInput accessibilityLabel="Trial notes" value={outcome.notes ?? ''}
          onChangeText={(notes) => setOutcome((old) => ({ ...old, notes }))}
          placeholder="What worked or failed?" multiline style={[styles.input, styles.notes]} />
        <ActionButton label="Stop and save trial" icon="stop" onPress={() => void complete()}
          disabled={busy} style={styles.largeButton} />
      </View>
    </> : null}

    {message ? <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text> : null}
    {busy ? <ActivityIndicator color={palette.primary} /> : null}

    <View style={styles.card}>
      <Text style={styles.sectionTitle}>Results on this phone</Text>
      <Text style={styles.detail}>{summary.trials} completed trials</Text>
      <Text style={styles.detail}>Task success: {summary.taskSuccessRate === null ? '—' : `${Math.round(summary.taskSuccessRate * 100)}%`}</Text>
      <Text style={styles.detail}>Item misses: {summary.itemMissRate === null ? '—' : `${Math.round(summary.itemMissRate * 100)}%`}</Text>
      <Text style={styles.detail}>False positives: {summary.itemFalsePositiveRate === null ? '—' : `${Math.round(summary.itemFalsePositiveRate * 100)}%`}</Text>
      <Text style={styles.detail}>Request or capture → first answer audio, median: {formatMs(summary.usefulAnswerP50Ms)}</Text>
      <Text style={styles.detail}>Model response, median: {formatMs(summary.modelP50Ms)}</Text>
      <Text style={styles.hint}>Answer timing excludes trial instructions and other setup speech. Older runs without an action and answer marker show a blank. Export JSONL for every event and device reading; CSV is easier to compare in a spreadsheet.</Text>
      <ActionButton label="Share detailed JSONL" icon="share" variant="secondary"
        onPress={() => void exportFile('jsonl')} disabled={busy || !runs.length} />
      <ActionButton label="Share comparison CSV" icon="table-chart" variant="secondary"
        onPress={() => void exportFile('csv')} disabled={busy || !runs.length} />
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  build: { color: palette.primary, fontSize: 15, fontWeight: '800' },
  largeButton: { minHeight: 72 },
  card: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1,
    borderRadius: 12, padding: 16, gap: 12 },
  sectionTitle: { color: palette.text, fontSize: 21, fontWeight: '800' },
  detail: { color: palette.text, fontSize: 16, lineHeight: 23 },
  hint: { color: palette.mutedText, fontSize: 14, lineHeight: 20 },
  field: { gap: 8 },
  fieldLabel: { color: palette.text, fontSize: 16, fontWeight: '700' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { paddingHorizontal: 13, paddingVertical: 11, minHeight: 44, borderRadius: 9,
    borderColor: palette.border, borderWidth: 1, backgroundColor: palette.surface },
  choiceSelected: { backgroundColor: palette.primary, borderColor: palette.primary },
  choiceLabel: { color: palette.primary, fontSize: 15, fontWeight: '700' },
  choiceLabelSelected: { color: '#FFFFFF' },
  input: { borderColor: palette.border, borderWidth: 1, borderRadius: 9, backgroundColor: palette.surface,
    padding: 13, color: palette.text, fontSize: 16, minHeight: 50 },
  notes: { minHeight: 90, textAlignVertical: 'top' },
  message: { color: palette.primary, fontSize: 15, lineHeight: 22 },
});
