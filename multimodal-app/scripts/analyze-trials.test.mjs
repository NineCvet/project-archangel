import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportMarkdown, summarizeTrials } from './analyze-trials.mjs';

function run(variant, scenarioId, targetPresent, found, responseMs) {
  return { status: 'finished', task: 'item', scenarioId, manifest: { variant },
    events: [{ phase: 'trial_start', elapsedMs: 0 }, { phase: 'inference_start', elapsedMs: 100 },
      { phase: 'inference_end', elapsedMs: responseMs }, { phase: 'answer_ready', elapsedMs: responseMs + 50 },
      { phase: 'first_audio', elapsedMs: responseMs + 100 }],
    outcome: { targetPresent, found, taskCompleted: found === targetPresent, quality: found === targetPresent ? 2 : 0,
      groundedness: 1, clarity: 2 }, peakMetrics: { peakPssKb: 256000 } };
}

test('separates misses, false positives, and percentile latency by variant', () => {
  const summaries = summarizeTrials([
    run('B0', 'visible-1', true, false, 1100), run('B0', 'absent-1', false, true, 2100),
    run('V1', 'visible-1', true, true, 3100), run('V1', 'absent-1', false, false, 4100),
    { status: 'active', manifest: { variant: 'V1' }, outcome: {} },
  ]);
  assert.equal(summaries.length, 2);
  assert.equal(summaries[0].itemMissRate, 1);
  assert.equal(summaries[0].itemFalsePositiveRate, 1);
  assert.equal(summaries[1].itemMissRate, 0);
  assert.equal(summaries[1].itemFalsePositiveRate, 0);
  assert.equal(summaries[1].modelMs.p90, 4000);
  assert.match(reportMarkdown(summaries), /V1/);
});

test('keeps speech errors separate from answer errors and measures local token speed', () => {
  const sample = run('L1', 'cup-1', true, true, 1100);
  sample.events[2].details = { output_tokens: 50 };
  sample.events.push({ phase: 'transcript_ready', elapsedMs: 90,
    details: { provider: 'openai', estimatedCostUsd: 0.000075 } });
  sample.outcome.transcriptCorrect = false;
  sample.outcome.answerCorrect = true;
  sample.outcome.usefulNextStep = 2;
  sample.outcome.uncertainty = 1;
  sample.startMetrics = { networkRxBytes: 100, networkTxBytes: 50, installedAppBytes: 209715200 };
  sample.endMetrics = { networkRxBytes: 2098, networkTxBytes: 100, installedAppBytes: 209715200 };
  const [summary] = summarizeTrials([sample]);
  assert.equal(summary.outputTokensPerSecond.p50, 50);
  assert.equal(summary.transcriptErrorRate, 1);
  assert.equal(summary.answerErrorRate, 0);
  assert.equal(summary.usefulNextStep, 2);
  assert.equal(summary.uncertainty, 1);
  assert.equal(summary.installedAppMb, 200);
  assert.equal(summary.meanNetworkKb, 2);
  assert.equal(summary.estimatedCostUsd, 0.000075);
});

test('keeps revised APK results distinct from earlier results for the same scenario', () => {
  const earlier = run('V2', 'same-bottle', true, false, 3100);
  earlier.manifest = { variant: 'V2', appVersion: '1.1.1', buildId: '1.1.1-V2' };
  const revised = run('V2', 'same-bottle', true, true, 1800);
  revised.manifest = { variant: 'V2', appVersion: '1.1.1', buildId: '1.1.1-V2-quality-pass' };
  const summaries = summarizeTrials([earlier, revised]);
  assert.equal(summaries.length, 2);
  assert.equal(summaries.find(row => row.variant === 'V2').itemMissRate, 1);
  assert.equal(summaries.find(row => row.variant === 'V2 [quality-pass]').itemMissRate, 0);
});

test('separates saved-hint audio from scan answers and pairs repeated captures and inference calls', () => {
  const sample = run('D1', 'cup-visible', true, true, 1100);
  sample.events = [
    { phase: 'trial_start', elapsedMs: 0 },
    { phase: 'first_audio', elapsedMs: 120 }, // Saved-location hint before any scan.
    { phase: 'speech_end', elapsedMs: 300 },
    { phase: 'camera_capture_start', elapsedMs: 500 },
    { phase: 'inference_start', elapsedMs: 600 },
    { phase: 'inference_end', elapsedMs: 1000 },
    { phase: 'answer_ready', elapsedMs: 1200 },
    { phase: 'first_audio', elapsedMs: 1250 },
    { phase: 'speech_end', elapsedMs: 1600 },
    { phase: 'camera_capture_start', elapsedMs: 2000 },
    { phase: 'inference_start', elapsedMs: 2100 },
    { phase: 'inference_end', elapsedMs: 2400 },
    { phase: 'answer_ready', elapsedMs: 2500 },
    { phase: 'first_audio', elapsedMs: 2560 },
    { phase: 'speech_interrupted', elapsedMs: 2600 },
  ];
  const [summary] = summarizeTrials([sample]);
  assert.equal(summary.trialStartToFirstAudioMs.p50, 120);
  assert.equal(summary.trialStartToFirstAnswerAudioMs.p50, 1250);
  assert.equal(summary.firstAnswerActionToAudioMs.p50, 750);
  assert.equal(summary.answerReadyToAudioMs.count, 2);
  assert.equal(summary.answerReadyToAudioMs.p50, 50);
  assert.equal(summary.itemCaptureToAnswerAudioMs.count, 2);
  assert.equal(summary.itemCaptureToAnswerAudioMs.p90, 750);
  assert.equal(summary.modelMs.count, 2);
  assert.equal(summary.modelMs.p90, 400);
  assert.equal(summary.answerSpeechDurationMs.count, 1);
  assert.equal(summary.answerSpeechDurationMs.p50, 350);
  assert.match(reportMarkdown([summary]), /Trial start → any audio/);
  assert.match(reportMarkdown([summary]), /Item capture → answer audio/);
});

test('uses request start for conversation response time and omits phases absent from older exports', () => {
  const sample = run('L1', 'follow-up', true, true, 1000);
  sample.task = 'conversation';
  sample.events = [
    { phase: 'trial_start', elapsedMs: 0 },
    { phase: 'request_start', elapsedMs: 200 },
    { phase: 'answer_ready', elapsedMs: 900 },
    { phase: 'first_audio', elapsedMs: 930 },
    { phase: 'speech_end', elapsedMs: 1450 },
  ];
  const [summary] = summarizeTrials([sample]);
  assert.equal(summary.requestToAnswerAudioMs.p50, 730);
  assert.equal(summary.firstAnswerActionToAudioMs.p50, 730);
  assert.equal(summary.trialStartToFirstAnswerAudioMs.p50, 930);
  assert.equal(summary.answerReadyToAudioMs.p50, 30);
  assert.equal(summary.answerSpeechDurationMs.p50, 520);
  assert.equal(summary.itemCaptureToAnswerAudioMs.count, 0);
  const legacy = run('L1', 'legacy', true, true, 1000);
  legacy.events = [{ phase: 'trial_start', elapsedMs: 0 }, { phase: 'first_audio', elapsedMs: 600 }];
  const [older] = summarizeTrials([legacy]);
  assert.equal(older.trialStartToFirstAudioMs.p50, 600);
  assert.equal(older.trialStartToFirstAnswerAudioMs.count, 0);
  assert.equal(older.answerReadyToAudioMs.count, 0);
  assert.equal(older.requestToAnswerAudioMs.count, 0);
  assert.match(reportMarkdown([older]), /—/);
});

test('does not assign late audio or an errored speech end to an earlier answer', () => {
  const sample = run('V1', 'rescan', true, true, 1000);
  sample.events = [
    { phase: 'trial_start', elapsedMs: 0 },
    { phase: 'camera_capture_start', elapsedMs: 100 },
    { phase: 'answer_ready', elapsedMs: 400 },
    { phase: 'camera_capture_start', elapsedMs: 500 }, // Supersedes the first answer before speech starts.
    { phase: 'first_audio', elapsedMs: 600 },
    { phase: 'answer_ready', elapsedMs: 900 },
    { phase: 'first_audio', elapsedMs: 930 },
    { phase: 'speech_error', elapsedMs: 950 },
    { phase: 'speech_end', elapsedMs: 1100 },
  ];
  const [summary] = summarizeTrials([sample]);
  assert.equal(summary.trialStartToFirstAudioMs.p50, 600);
  assert.equal(summary.trialStartToFirstAnswerAudioMs.p50, 930);
  assert.equal(summary.itemCaptureToAnswerAudioMs.count, 1);
  assert.equal(summary.itemCaptureToAnswerAudioMs.p50, 430);
  assert.equal(summary.answerSpeechDurationMs.count, 0);
});

test('compares only shared scenarios with balanced repeats and separate speech/profile settings', () => {
  const configured = (variant, id, time, speech = 'android') => {
    const sample = run(variant, id, true, true, time);
    sample.manifest.speech = { input: speech, output: 'sherpa' };
    sample.manifest.explanation = { ageBand: 'adult', detail: 'balanced', vocabulary: 'standard', speakingRate: 0.86 };
    return sample;
  };
  const summaries = summarizeTrials([
    configured('B0', 'shared', 1100), configured('B0', 'shared', 1200), configured('B0', 'only-b0', 1300),
    configured('V1', 'shared', 2100), configured('V1', 'only-v1', 2200),
    configured('V2', 'shared', 3100, 'whisper'),
  ]);
  const b0 = summaries.find((row) => row.variant === 'B0');
  const v1 = summaries.find((row) => row.variant === 'V1');
  const v2 = summaries.find((row) => row.variant === 'V2');
  assert.equal(b0.runs, 1);
  assert.equal(b0.availableRuns, 3);
  assert.equal(v1.runs, 1);
  assert.equal(v1.availableRuns, 2);
  assert.equal(b0.matchedScenarios, 1);
  assert.equal(b0.comparison, 'matched');
  assert.equal(v2.comparison, 'descriptive_only');
  assert.match(v2.configuration, /STT whisper/);
  assert.match(reportMarkdown(summaries), /1 \/ 3/);
});

test('shows no comparative metrics when variants have no shared ground truth', () => {
  const a = run('B0', 'same-id', true, true, 1100);
  const b = run('V1', 'same-id', false, false, 2100);
  const summaries = summarizeTrials([a, b]);
  assert.equal(summaries[0].runs, 0);
  assert.equal(summaries[1].runs, 0);
  assert.equal(summaries[0].taskSuccessRate, null);
  assert.match(reportMarkdown(summaries), /No scenario with matching task and ground truth appears in two or more builds/);
});

test('keeps task branches in separate cohorts when all variants lack one global shared scene', () => {
  const b0Item = run('B0', 'item-1', true, true, 1100);
  const v1Item = run('V1', 'item-1', true, true, 2100);
  const b0Talk = run('B0', 'talk-1', true, true, 1200);
  b0Talk.task = 'conversation';
  const l1Talk = run('L1', 'talk-1', true, true, 2200);
  l1Talk.task = 'conversation';
  const summaries = summarizeTrials([b0Item, v1Item, b0Talk, l1Talk]);
  assert.equal(summaries.length, 4);
  assert.ok(summaries.every((row) => row.runs === 1 && row.comparison === 'matched'));
  assert.equal(new Set(summaries.map((row) => row.comparisonId)).size, 2);
  assert.match(reportMarkdown(summaries), /item task/);
  assert.match(reportMarkdown(summaries), /conversation task/);
});

test('does not blend selectable BASE and O1 model choices into one treatment', () => {
  const baseSmall = run('BASE', 'shared', true, true, 1100);
  baseSmall.manifest.assistantMode = 'offline';
  baseSmall.manifest.model = { conversation: 'qwen3', camera: 'detector' };
  const baseVision = run('BASE', 'shared', true, true, 2100);
  baseVision.manifest.assistantMode = 'offline';
  baseVision.manifest.model = { conversation: 'qwen3', camera: 'smol500' };
  const onlineLuna = run('O1', 'shared', true, true, 3100);
  onlineLuna.manifest.assistantMode = 'online';
  onlineLuna.events.push({ phase: 'inference_start', elapsedMs: 200,
    details: { backend: 'online', model: 'gpt-6-luna' } });
  const onlineTerra = run('O1', 'shared', true, true, 4100);
  onlineTerra.manifest.assistantMode = 'online';
  onlineTerra.events.push({ phase: 'inference_start', elapsedMs: 200,
    details: { backend: 'online', model: 'gpt-6.1-terra' } });
  const summaries = summarizeTrials([baseSmall, baseVision, onlineLuna, onlineTerra]);
  assert.equal(summaries.length, 4);
  assert.ok(summaries.every((row) => row.runs === 1));
  assert.equal(new Set(summaries.map((row) => row.variant)).size, 4);
  assert.match(reportMarkdown(summaries), /BASE \(offline; qwen3 \/ smol500\)/);
  assert.match(reportMarkdown(summaries), /O1 \(online; gpt-6\.1-terra\)/);
});
