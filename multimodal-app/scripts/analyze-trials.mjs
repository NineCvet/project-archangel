import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}
function mean(values) { return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null; }
function pct(part, total) { return total ? part / total : null; }
function validNumber(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
function orderedEvents(run) {
  return (run.events || []).map((event, index) => ({ ...event, index }))
    .filter((event) => validNumber(event.elapsedMs) !== null && typeof event.phase === 'string')
    .sort((a, b) => a.elapsedMs - b.elapsedMs || a.index - b.index)
    .map((event, sequence) => ({ ...event, sequence }));
}
function firstTime(events, phase) { return events.find((event) => event.phase === phase)?.elapsedMs ?? null; }
function pairedDurations(events, startPhase, endPhase) {
  const durations = [];
  let start = null;
  for (const event of events) {
    if (event.phase === startPhase) start = event.elapsedMs;
    else if (event.phase === endPhase && start !== null && event.elapsedMs >= start) {
      durations.push(event.elapsedMs - start);
      start = null;
    }
  }
  return durations;
}
// Pair each completed answer with the next audible start, never with a hint spoken before it.
function answerAudioEvents(events) {
  const pairs = [];
  let ready = null;
  for (const event of events) {
    if (event.phase === 'answer_ready') ready = event;
    else if (event.phase === 'request_start' || event.phase === 'camera_capture_start') ready = null;
    else if (event.phase === 'first_audio' && ready && event.elapsedMs >= ready.elapsedMs) {
      pairs.push({ ready, audio: event });
      ready = null;
    }
  }
  return pairs;
}
function completedSpeechDurations(events, answers) {
  return answers.flatMap(({ audio }) => {
    const later = events.filter((event) => event.sequence > audio.sequence);
    const boundary = later.find((event) =>
      event.phase === 'speech_end' || event.phase === 'speech_interrupted' ||
      event.phase === 'speech_error' || event.phase === 'first_audio');
    return boundary?.phase === 'speech_end' ? [boundary.elapsedMs - audio.elapsedMs] : [];
  });
}
function actionToAnswerAudio(events, pairs, actionPhase) {
  const actions = events.filter((event) => event.phase === actionPhase);
  return actions.flatMap((action, index) => {
    const next = actions[index + 1]?.sequence ?? Infinity;
    const pair = pairs.find(({ ready, audio }) => ready.sequence > action.sequence &&
      audio.sequence < next);
    return pair ? [pair.audio.elapsedMs - action.elapsedMs] : [];
  });
}
function timingSamples(run) {
  const events = orderedEvents(run);
  const trialStart = firstTime(events, 'trial_start');
  const firstAudio = firstTime(events, 'first_audio');
  const answers = answerAudioEvents(events);
  const actionPhases = run.task === 'conversation' ? ['request_start'] :
    ['camera_capture_start', 'request_start'];
  const actionFor = ({ ready }) => events.filter((event) => event.sequence < ready.sequence &&
    actionPhases.includes(event.phase)).at(-1);
  const firstAnswer = answers.find((pair) => actionFor(pair)) || answers[0];
  const firstAnswerAction = firstAnswer && actionFor(firstAnswer);
  return {
    trialStartToFirstAudio: trialStart !== null && firstAudio !== null && firstAudio >= trialStart
      ? [firstAudio - trialStart] : [],
    trialStartToFirstAnswerAudio: firstAnswer && trialStart !== null &&
      firstAnswer.audio.elapsedMs >= trialStart ? [firstAnswer.audio.elapsedMs - trialStart] : [],
    firstAnswerActionToAudio: firstAnswerAction && firstAnswer.audio.elapsedMs >= firstAnswerAction.elapsedMs
      ? [firstAnswer.audio.elapsedMs - firstAnswerAction.elapsedMs] : [],
    answerReadyToAudio: answers.map(({ ready, audio }) => audio.elapsedMs - ready.elapsedMs),
    itemCaptureToAnswerAudio: run.task === 'item'
      ? actionToAnswerAudio(events, answers, 'camera_capture_start') : [],
    requestToAnswerAudio: actionToAnswerAudio(events, answers, 'request_start'),
    answerSpeechDuration: completedSpeechDurations(events, answers),
    inferenceCall: pairedDurations(events, 'inference_start', 'inference_end'),
  };
}
function configuration(run) {
  const speech = run.manifest?.speech || {};
  const explanation = run.manifest?.explanation || {};
  const values = [speech.input, speech.output, explanation.ageBand, explanation.detail,
    explanation.vocabulary, explanation.speakingRate];
  const recorded = values.every((value) => value !== undefined && value !== null && value !== '');
  const normalized = values.map((value) => value === undefined || value === null || value === ''
    ? 'unrecorded' : String(value));
  return { key: JSON.stringify([run.task, ...normalized]), recorded,
    label: `${run.task || 'unrecorded'} task; STT ${normalized[0]}, TTS ${normalized[1]}; age ${normalized[2]}, detail ${normalized[3]}, ` +
      `vocabulary ${normalized[4]}, pace ${normalized[5]}` };
}
function scenarioKey(run) {
  if (!run.scenarioId || !run.task) return null;
  return JSON.stringify([run.task, run.scenarioId, run.expected ?? '',
    run.task === 'item' ? run.outcome?.targetPresent ?? 'unrecorded' : null]);
}
function analysisArm(run) {
  const manifest = run.manifest || {};
  const variantId = manifest.variant || 'unknown';
  const revisionPrefix = manifest.appVersion && `${manifest.appVersion}-${variantId}-`;
  const revision = revisionPrefix && typeof manifest.buildId === 'string' && manifest.buildId.startsWith(revisionPrefix)
    ? manifest.buildId.slice(revisionPrefix.length) : '';
  const variant = revision ? `${variantId} [${revision}]` : variantId;
  if (variantId !== 'BASE' && variantId !== 'O1') return variant;
  const mode = run.manifest?.assistantMode || 'unrecorded';
  const onlineModels = [...new Set((run.events || []).filter((event) =>
    event.phase === 'inference_start' && event.details?.backend === 'online' &&
    typeof event.details?.model === 'string').map((event) => event.details.model))].sort();
  const selected = mode === 'online'
    ? onlineModels.join(' + ') || 'online model unrecorded'
    : `${run.manifest?.model?.conversation || 'model unrecorded'} / ` +
      `${run.manifest?.model?.camera || 'camera model unrecorded'}`;
  return `${variant} (${mode}; ${selected})`;
}
function comparableGroups(finished) {
  const byConfiguration = new Map();
  for (const run of finished) {
    const config = configuration(run);
    if (!byConfiguration.has(config.key)) byConfiguration.set(config.key, { config, runs: [] });
    byConfiguration.get(config.key).runs.push(run);
  }
  const groups = [];
  for (const { config, runs } of byConfiguration.values()) {
    const variants = [...new Set(runs.map(analysisArm))].sort();
    const byVariant = new Map(variants.map((variant) =>
      [variant, runs.filter((run) => analysisArm(run) === variant)]));
    if (variants.length === 1) {
      groups.push({ id: `${config.key}:${variants[0]}`, config, variants, matchedScenarios: null, selected: byVariant,
        available: byVariant, comparison: 'descriptive_only' });
      continue;
    }
    const byScenario = new Map();
    for (const variant of variants) for (const run of byVariant.get(variant)) {
      const key = scenarioKey(run);
      if (!key) continue;
      if (!byScenario.has(key)) byScenario.set(key, new Map());
      const entries = byScenario.get(key);
      if (!entries.has(variant)) entries.set(variant, []);
      entries.get(variant).push(run);
    }
    const cohorts = new Map();
    for (const [key, entries] of byScenario) {
      if (entries.size < 2) continue;
      const cohortVariants = [...entries.keys()].sort();
      const cohortKey = JSON.stringify(cohortVariants);
      if (!cohorts.has(cohortKey)) cohorts.set(cohortKey, { variants: cohortVariants, scenarios: [] });
      cohorts.get(cohortKey).scenarios.push({ key, entries });
    }
    if (!cohorts.size) {
      groups.push({ id: `${config.key}:none`, config, variants, matchedScenarios: 0,
        selected: new Map(variants.map((variant) => [variant, []])),
        available: byVariant, comparison: 'no_shared_scenarios' });
      continue;
    }
    const compared = new Set();
    for (const [cohortKey, cohort] of cohorts) {
      const selected = new Map(cohort.variants.map((variant) => [variant, []]));
      for (const { entries } of cohort.scenarios.sort((a, b) => a.key.localeCompare(b.key))) {
        const sameScenario = cohort.variants.map((variant) => entries.get(variant)
          .sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || ''))));
        const repeats = Math.min(...sameScenario.map((items) => items.length));
        cohort.variants.forEach((variant, index) => selected.get(variant).push(...sameScenario[index].slice(0, repeats)));
      }
      cohort.variants.forEach((variant) => compared.add(variant));
      groups.push({ id: `${config.key}:${cohortKey}`, config, variants: cohort.variants,
        matchedScenarios: cohort.scenarios.length, selected, available: byVariant, comparison: 'matched' });
    }
    for (const variant of variants.filter((candidate) => !compared.has(candidate))) {
      groups.push({ id: `${config.key}:${variant}:unpaired`, config, variants: [variant], matchedScenarios: null,
        selected: new Map([[variant, byVariant.get(variant)]]), available: byVariant,
        comparison: 'descriptive_only' });
    }
  }
  return groups.sort((a, b) => a.config.label.localeCompare(b.config.label) || a.id.localeCompare(b.id));
}
function outputTokensPerSecond(run) {
  let start = null;
  let durationMs = 0;
  let outputTokens = 0;
  for (const event of orderedEvents(run)) {
    if (event.phase === 'inference_start') start = event.elapsedMs;
    if (event.phase !== 'inference_end' || start === null) continue;
    const tokens = validNumber(event.details?.output_tokens ?? event.details?.outputTokens);
    if (tokens !== null && event.elapsedMs > start) {
      durationMs += event.elapsedMs - start;
      outputTokens += tokens;
    }
    start = null;
  }
  return durationMs ? outputTokens * 1000 / durationMs : null;
}

export function summarizeTrials(runs) {
  const finished = runs.filter((run) => run.status === 'finished' && run.outcome);
  return comparableGroups(finished).flatMap((comparison) => comparison.variants.map((variant) => {
    const group = comparison.selected.get(variant);
    const item = group.filter((run) => run.task === 'item');
    const present = item.filter((run) => run.outcome.targetPresent === true);
    const absent = item.filter((run) => run.outcome.targetPresent === false);
    const completed = group.filter((run) => run.outcome.taskCompleted === true).length;
    const timing = group.map(timingSamples);
    const sample = (field) => timing.flatMap((entry) => entry[field]);
    const latency = (field) => {
      const values = sample(field);
      return { count: values.length, p50: percentile(values, 0.5), p90: percentile(values, 0.9),
        p95: percentile(values, 0.95) };
    };
    const tokenRate = group.map(outputTokensPerSecond).filter((value) => value !== null);
    const pss = group.map((run) => validNumber(run.peakMetrics?.peakPssKb)).filter((value) => value !== null);
    const installed = group.map((run) => validNumber(run.endMetrics?.installedAppBytes ??
      run.startMetrics?.installedAppBytes)).filter((value) => value !== null);
    const network = group.map((run) => {
      const rxStart = validNumber(run.startMetrics?.networkRxBytes);
      const rxEnd = validNumber(run.endMetrics?.networkRxBytes);
      const txStart = validNumber(run.startMetrics?.networkTxBytes);
      const txEnd = validNumber(run.endMetrics?.networkTxBytes);
      return rxStart !== null && rxEnd !== null && txStart !== null && txEnd !== null
        ? Math.max(0, rxEnd - rxStart) + Math.max(0, txEnd - txStart) : null;
    }).filter((value) => value !== null);
    const score = (field) => mean(group.map((run) => validNumber(run.outcome[field])).filter((value) => value !== null));
    const usage = group.flatMap((run) => run.events || []).filter((event) => event.phase === 'server_response')
      .map((event) => event.details || {});
    const speechUsage = group.flatMap((run) => run.events || []).filter((event) =>
      event.phase === 'transcript_ready' && event.details?.provider === 'openai')
      .map((event) => event.details || {});
    const sumUsage = (key) => usage.reduce((sum, event) => sum + (validNumber(event[key]) || 0), 0);
    return { variant, comparisonId: comparison.id, configuration: comparison.config.label,
      configurationRecorded: comparison.config.recorded,
      comparison: comparison.comparison, availableRuns: comparison.available.get(variant).length,
      runs: group.length, scenarios: [...new Set(group.map(scenarioKey).filter(Boolean))].length,
      matchedScenarios: comparison.matchedScenarios,
      taskSuccessRate: pct(completed, group.length),
      itemMissRate: pct(present.filter((run) => run.outcome.found === false).length, present.length),
      itemFalsePositiveRate: pct(absent.filter((run) => run.outcome.found === true).length, absent.length),
      trialStartToFirstAudioMs: latency('trialStartToFirstAudio'),
      trialStartToFirstAnswerAudioMs: latency('trialStartToFirstAnswerAudio'),
      firstAnswerActionToAudioMs: latency('firstAnswerActionToAudio'),
      answerReadyToAudioMs: latency('answerReadyToAudio'),
      itemCaptureToAnswerAudioMs: latency('itemCaptureToAnswerAudio'),
      requestToAnswerAudioMs: latency('requestToAnswerAudio'),
      answerSpeechDurationMs: latency('answerSpeechDuration'),
      modelMs: latency('inferenceCall'),
      outputTokensPerSecond: { p50: percentile(tokenRate, 0.5), p90: percentile(tokenRate, 0.9) },
      peakPssMb: pss.length ? Math.round(Math.max(...pss) / 1024) : null,
      installedAppMb: installed.length ? Math.round(Math.max(...installed) / 1048576) : null,
      meanNetworkKb: network.length ? Math.round(mean(network) / 1024) : null,
      quality: score('quality'), groundedness: score('groundedness'), clarity: score('clarity'),
      usefulNextStep: score('usefulNextStep'), uncertainty: score('uncertainty'),
      transcriptErrorRate: pct(group.filter((run) => run.outcome.transcriptCorrect === false).length,
        group.filter((run) => typeof run.outcome.transcriptCorrect === 'boolean').length),
      answerErrorRate: pct(group.filter((run) => run.outcome.answerCorrect === false).length,
        group.filter((run) => typeof run.outcome.answerCorrect === 'boolean').length),
      serverInputTokens: sumUsage('inputTokens'), serverOutputTokens: sumUsage('outputTokens'),
      estimatedCostUsd: sumUsage('estimatedCostUsd') + speechUsage.reduce((sum, event) =>
        sum + (validNumber(event.estimatedCostUsd) || 0), 0) };
  }));
}

function percent(value) { return value === null ? '—' : `${Math.round(value * 100)}%`; }
function millis(value) { return value === null ? '—' : `${(value / 1000).toFixed(1)}s`; }
function score(value) { return value === null ? '—' : value.toFixed(2); }
function latencyCell(value) {
  return value.count ? `${['p50', 'p90', 'p95'].map((p) => millis(value[p])).join(' / ')} (n=${value.count})` : '—';
}

export function reportMarkdown(summaries) {
  const lines = ['# Archangel trial comparison', ''];
  if (!summaries.length) return [...lines, 'No finished trials to compare.', ''].join('\n');
  const cohorts = [...new Set(summaries.map((row) => row.comparisonId))];
  for (const cohort of cohorts) {
    const rows = summaries.filter((row) => row.comparisonId === cohort);
    const first = rows[0];
    lines.push(`## ${first.configuration}`, '', `Build cohort: ${rows.map((row) => row.variant).join(', ')}`, '');
    if (!first.configurationRecorded) lines.push('Speech or profile settings were not recorded for these runs; verify them before comparing builds.', '');
    if (first.comparison === 'matched') {
      lines.push(`${first.matchedScenarios} shared scenario/ground-truth combinations across ${rows.length} builds; repeats are balanced per scenario.`, '');
    } else if (first.comparison === 'no_shared_scenarios') {
      lines.push('No scenario with matching task and ground truth appears in two or more builds in this settings group. No comparative metrics are shown.', '');
    } else lines.push('Only one build has this settings combination. These results are descriptive, not a cross-build comparison.', '');
    lines.push('| Build | Runs used / available | Scenarios used | Success | Miss | False + | Quality / grounded / clear / useful / uncertainty | Transcript error | Answer error |',
      '| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |');
    for (const row of rows) lines.push(`| ${row.variant} | ${row.runs} / ${row.availableRuns} | ${row.scenarios} | ` +
      `${percent(row.taskSuccessRate)} | ${percent(row.itemMissRate)} | ${percent(row.itemFalsePositiveRate)} | ` +
      `${score(row.quality)} / ${score(row.groundedness)} / ${score(row.clarity)} / ` +
      `${score(row.usefulNextStep)} / ${score(row.uncertainty)} | ` +
      `${percent(row.transcriptErrorRate)} | ${percent(row.answerErrorRate)} |`);
    lines.push('', '| Build | Trial start → any audio | Trial start → first answer audio | Action → first answer audio | Answer ready → answer audio (all replies) | Request → answer audio (all turns) | Item capture → answer audio (all scans) | Inference call | Answer speech duration |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of rows) lines.push(`| ${row.variant} | ${latencyCell(row.trialStartToFirstAudioMs)} | ` +
      `${latencyCell(row.trialStartToFirstAnswerAudioMs)} | ${latencyCell(row.firstAnswerActionToAudioMs)} | ` +
      `${latencyCell(row.answerReadyToAudioMs)} | ${latencyCell(row.requestToAnswerAudioMs)} | ` +
      `${latencyCell(row.itemCaptureToAnswerAudioMs)} | ${latencyCell(row.modelMs)} | ` +
      `${latencyCell(row.answerSpeechDurationMs)} |`);
    lines.push('', '| Build | Output tok/s p50 | Peak PSS | Installed | Network/run | Est. API $ |',
      '| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const row of rows) lines.push(`| ${row.variant} | ` +
      `${row.outputTokensPerSecond.p50 === null ? '—' : row.outputTokensPerSecond.p50.toFixed(1)} | ` +
      `${row.peakPssMb === null ? '—' : `${row.peakPssMb} MB`} | ` +
      `${row.installedAppMb === null ? '—' : `${row.installedAppMb} MB`} | ` +
      `${row.meanNetworkKb === null ? '—' : `${row.meanNetworkKb} KB`} | ${row.estimatedCostUsd.toFixed(4)} |`);
    lines.push('');
  }
  lines.push('Times use available phase events. Trial start → any audio includes navigation, setup, and saved-location hints; use action → first answer audio for response latency. The first answer is the first audible answer linked to a request/capture when that phase exists; older exports fall back to the first answer_ready → first_audio pair. Missing phase pairs are omitted. Inference call timing pairs each start and end separately. Peak PSS is app process memory, not total device RAM. API cost is an estimate from model and transcription usage events.', '');
  return lines.join('\n');
}

async function main(paths) {
  if (!paths.length) throw new Error('Usage: node scripts/analyze-trials.mjs <export1.jsonl> [export2.jsonl ...]');
  const runs = [];
  for (const path of paths) {
    const lines = (await readFile(path, 'utf8')).split(/\r?\n/).filter(Boolean);
    for (const [index, line] of lines.entries()) {
      try { runs.push(JSON.parse(line)); }
      catch { throw new Error(`Invalid JSONL at ${path}:${index + 1}`); }
    }
  }
  process.stdout.write(reportMarkdown(summarizeTrials(runs)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
