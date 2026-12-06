import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const fields = ['x', 'y', 'width', 'height'];
const roles = ['evaluation', 'control', 'uncertain'];
const identities = ['target', 'lookalike'];
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const booleanOrNull = (value) => typeof value === 'boolean' ? value : null;
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\ufeff/, ''));
const writeJson = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
const equalAsset = (expected, captured) => expected.sha256 === captured?.sha256 && expected.bytes === captured.bytes;
const captureKey = (item) => JSON.stringify([item.sessionId, item.recordingId, item.captureId]);

function localPhoto(directory, file, cache) {
  if (!text(file) || isAbsolute(file) || /^[a-z]:/i.test(file) || !/\.(jpe?g|png|webp)$/i.test(file)) {
    throw new Error('Use a relative JPEG, PNG, or WebP fixture path.');
  }
  const path = resolve(directory, file);
  if (!cache.has(path)) {
    const bytes = readFileSync(path);
    if (!bytes.length) throw new Error(`Empty fixture ${file}.`);
    cache.set(path, { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return { ...cache.get(path), file };
}

function validRegion(box) {
  return box && fields.every((key) => finite(box[key]) && box[key] >= 0 && box[key] <= 1) &&
    box.width > 0 && box.height > 0 && box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001;
}

function groups(items, key) {
  const result = new Map();
  for (const item of items) {
    const name = key(item);
    if (!result.has(name)) result.set(name, []);
    result.get(name).push(item);
  }
  return [...result.values()];
}

export function readIdentityDataset(path) {
  const raw = readJson(path);
  if (raw.schemaVersion !== 1 || !text(raw.id) || !Array.isArray(raw.cases) || !raw.cases.length) {
    throw new Error('Identity dataset requires a schema version of 1, a dataset ID, and one or more cases.');
  }
  const directory = dirname(resolve(path));
  const cache = new Map(), ids = new Set(), sessions = new Map(), sceneCaptures = new Map();
  const cases = raw.cases.map((entry) => {
    const { id, sessionId, recordingId, captureId, datasetSplit, role = 'evaluation', targetPresent, oracleIdentity,
      oracleRegion, file, reference = raw.reference, request = raw.request } = entry ?? {};
    if (![id, sessionId, recordingId, captureId, request].every(text) || ids.has(id)) {
      throw new Error('Use unique ROI IDs and include a session, recording, capture and request for each case.');
    }
    ids.add(id);
    const validTruth = role === 'uncertain' ? targetPresent === null && oracleIdentity == null
      : typeof targetPresent === 'boolean' && identities.includes(oracleIdentity);
    if (!['development', 'holdout'].includes(datasetSplit) || !roles.includes(role) || !validTruth ||
        !validRegion(oracleRegion) || (oracleIdentity === 'target' && !targetPresent)) {
      throw new Error(`Invalid split, role, identity, region, or scene truth for ${id}.`);
    }
    if (sessions.has(sessionId) && sessions.get(sessionId) !== datasetSplit) {
      throw new Error(`Session ${sessionId} crosses development and holdout.`);
    }
    sessions.set(sessionId, datasetSplit);
    const scene = localPhoto(directory, file, cache), saved = localPhoto(directory, reference, cache);
    if (scene.sha256 === saved.sha256 && role === 'evaluation') throw new Error(`Mark the exact reference self-match ${id} as a control.`);
    const item = { ...entry, role, request, scene, saved };
    const key = captureKey(item);
    if (sceneCaptures.has(scene.sha256) && sceneCaptures.get(scene.sha256) !== key) {
      throw new Error(`The same fixture bytes appear under multiple capture IDs (${id}).`);
    }
    sceneCaptures.set(scene.sha256, key);
    return item;
  });
  for (const capture of groups(cases, captureKey)) {
    const first = capture[0];
    if (capture.some((item) => item.scene.sha256 !== first.scene.sha256 || item.saved.sha256 !== first.saved.sha256 ||
        item.request !== first.request || item.targetPresent !== first.targetPresent || item.role !== first.role)) {
      throw new Error(`Capture ${first.captureId} must share source bytes, reference, request, scene truth, and role across its labeled regions.`);
    }
  }
  return { schemaVersion: raw.schemaVersion, id: raw.id, description: raw.description, cases };
}

function relativePhoto(path, destination) {
  const file = relative(dirname(resolve(destination)), path);
  if (!file || isAbsolute(file)) throw new Error('Keep the replay manifest and its images on the same drive.');
  return file.split(sep).join('/');
}

export function prepareIdentityReplay(dataset, destination) {
  return dataset.cases.map((item) => ({
    id: item.id, mode: 'item', request: item.request, file: relativePhoto(item.scene.path, destination),
    reference: relativePhoto(item.saved.path, destination), oracleRegion: item.oracleRegion,
    ...(item.oracleIdentity ? { oracleIdentity: item.oracleIdentity } : {}), ...(item.source ? { source: item.source } : {}),
  }));
}

function actualUiOutcome(output) {
  const advisory = (output ?? '').match(/^I can read (.+?) on a similar-looking item\.\s*Check the highlighted area\b/i);
  if (advisory) return { uiAlert: false, uiMarkAdvisory: true, uiReadMark: advisory[1], uiMarkSource: 'ocr' };
  if (/^The mark looks like the one on your saved photo\./i.test(output ?? '')) {
    return { uiAlert: false, uiMarkAdvisory: true, uiMarkSource: 'photographed-mark' };
  }
  if (/^Possible photo match for /i.test(output ?? '')) return { uiAlert: true, uiMarkAdvisory: false };
  if (/^No confident photo match for /i.test(output ?? '')) return { uiAlert: false, uiMarkAdvisory: false };
  return { uiAlert: null, uiMarkAdvisory: null };
}

function identityReply(item, result, threshold) {
  if (!result) return { runtimeStatus: 'unrecorded', diagnosticScore: null, diagnosticPositive: null, uiAlert: null,
    uiMarkAdvisory: null, nativeAlert: null, nativeVisibleMarkMatch: null, nativeMarkAdvisory: null, identityEvidence: null };
  const evidence = result.backendDetails;
  if (!equalAsset(item.scene, result.case.fixture) || !equalAsset(item.saved, result.case.reference) ||
      result.case.mode !== 'item' || result.case.request !== item.request) {
    throw new Error(`Captured fixture, reference or request changed for ${item.id}.`);
  }
  if (!validRegion(result.case.oracleRegion) || fields.some((key) =>
    Math.abs(result.case.oracleRegion[key] - item.oracleRegion[key]) > 0.000001)) {
    throw new Error(`Recorded diagnostic region disagrees for ${item.id}.`);
  }
  const recordedIdentity = [result.case.oracleIdentity, evidence?.oracleIdentity].filter((value) => value != null);
  if (recordedIdentity.some((value) => value !== item.oracleIdentity)) throw new Error(`Recorded crop identity disagrees for ${item.id}.`);
  const scored = evidence?.backend === 'saved-photo' && finite(evidence.oracleScore);
  const diagnosticScore = scored && !result.output?.startsWith('Replay error:') ? evidence.oracleScore : null;
  const { uiAlert, uiMarkAdvisory, uiReadMark, uiMarkSource } = actualUiOutcome(result.output);
  const nativeAlert = evidence?.backend === 'saved-photo' ? booleanOrNull(evidence.possibleMatch) : null;
  const nativeVisibleMarkMatch = evidence?.backend === 'saved-photo' ? booleanOrNull(evidence.visibleMarkMatch) : null;
  const mark = evidence?.backend === 'saved-photo' ? evidence.identityEvidence : null;
  const photographedMark = evidence?.backend === 'saved-photo' ? evidence.photographedMark ?? null : null;
  const identityEvidence = mark ? { expectedMark: mark.expectedMark ?? null, referenceMarkPresent: booleanOrNull(mark.referenceMarkPresent),
    candidateMarkPresent: booleanOrNull(mark.candidateMarkPresent), oracleMarkPresent: booleanOrNull(mark.oracleMarkPresent),
    status: mark.status ?? null, inferenceMs: finite(mark.inferenceMs) ? mark.inferenceMs : null } : null;
  const nativeMarkAdvisory = nativeAlert == null || (nativeVisibleMarkMatch == null && !photographedMark) ? null
    : !nativeAlert && (photographedMark?.advisory === true || (nativeVisibleMarkMatch === true && text(mark?.expectedMark)));
  const winner = validRegion(evidence) ? Object.fromEntries(fields.map((key) => [key, evidence[key]])) : null;
  return { runtimeStatus: result.status, output: result.output ?? null, diagnosticScore,
    diagnosticPositive: diagnosticScore == null ? null : diagnosticScore >= threshold,
    recordedIdentity: recordedIdentity[0] ?? null, uiAlert, nativeAlert,
    uiMarkAdvisory, uiReadMark: uiReadMark ?? null, uiMarkSource: uiMarkSource ?? null, nativeVisibleMarkMatch,
    nativeMarkAdvisory, identityEvidence, photographedMark,
    uiNativeMismatch: uiAlert != null && nativeAlert != null && uiAlert !== nativeAlert,
    uiMarkNativeMismatch: uiMarkAdvisory != null && nativeMarkAdvisory != null && uiMarkAdvisory !== nativeMarkAdvisory,
    uiMarkTextMismatch: Boolean(uiReadMark && text(mark?.expectedMark) && uiReadMark.trim().toLowerCase() !== mark.expectedMark.trim().toLowerCase()),
    winner, winnerScore: finite(evidence?.score) ? evidence.score : null,
    referenceIndex: Number.isInteger(evidence?.referenceIndex) ? evidence.referenceIndex : null };
}

function alignsWithTarget(winner, target) {
  const x = Math.max(0, Math.min(winner.x + winner.width, target.x + target.width) - Math.max(winner.x, target.x));
  const y = Math.max(0, Math.min(winner.y + winner.height, target.y + target.height) - Math.max(winner.y, target.y));
  const overlap = x * y;
  return overlap >= 0.50 * target.width * target.height && overlap >= 0.20 * winner.width * winner.height;
}

function captureAlignment(replies, targets) {
  const assessed = replies.filter(({ winner }) => winner && targets.length);
  const alignments = new Set(assessed.map(({ winner }) => targets.some(({ oracleRegion }) => alignsWithTarget(winner, oracleRegion))));
  return { value: alignments.size === 1 && assessed.length === replies.length ? [...alignments][0] : null, inconsistent: alignments.size > 1 };
}

function captureResult(rows) {
  const { sessionId, recordingId, captureId, datasetSplit, targetPresent, role } = rows[0];
  const replies = rows.filter(({ uiAlert }) => uiAlert != null);
  const decisions = new Set(replies.map(({ uiAlert }) => uiAlert));
  const uiAlert = decisions.size === 1 ? replies[0].uiAlert : null;
  const advisoryDecisions = new Set(replies.map(({ uiMarkAdvisory }) => uiMarkAdvisory));
  const uiMarkAdvisory = advisoryDecisions.size === 1 ? replies[0].uiMarkAdvisory : null;
  const targets = rows.filter(({ oracleIdentity }) => oracleIdentity === 'target');
  const identity = captureAlignment(replies.filter(({ uiAlert }) => uiAlert), targets);
  const advisory = captureAlignment(replies.filter(({ uiMarkAdvisory }) => uiMarkAdvisory), targets);
  const pairedTargets = targets.filter(({ diagnosticScore }) => finite(diagnosticScore));
  const lookalikes = rows.filter(({ oracleIdentity, diagnosticScore }) => oracleIdentity === 'lookalike' && finite(diagnosticScore));
  const pairedScoreMargin = pairedTargets.length && lookalikes.length
    ? Math.min(...pairedTargets.map(({ diagnosticScore }) => diagnosticScore)) - Math.max(...lookalikes.map(({ diagnosticScore }) => diagnosticScore)) : null;
  return { sessionId, recordingId, captureId, datasetSplit, targetPresent, role, uiAlert, localized: uiAlert === true ? identity.value : null,
    uiMarkAdvisory, advisoryLocalized: uiMarkAdvisory === true ? advisory.value : null,
    inconsistentUiAlert: decisions.size > 1, inconsistentLocalization: identity.inconsistent,
    inconsistentMarkAdvisory: advisoryDecisions.size > 1, inconsistentAdvisoryLocalization: advisory.inconsistent,
    uiNativeMismatch: rows.some(({ uiNativeMismatch }) => uiNativeMismatch),
    uiMarkNativeMismatch: rows.some(({ uiMarkNativeMismatch }) => uiMarkNativeMismatch),
    uiMarkTextMismatch: rows.some(({ uiMarkTextMismatch }) => uiMarkTextMismatch),
    recordedUiReplies: replies.length, regionIds: rows.map(({ id }) => id), pairedScoreMargin };
}

function scoreSummary(rows) {
  const scored = rows.filter(({ diagnosticScore }) => finite(diagnosticScore));
  const scores = scored.map(({ diagnosticScore }) => diagnosticScore).sort((a, b) => a - b);
  const mid = Math.floor(scores.length / 2);
  return { recorded: scored.length, planned: rows.length, atOrAboveThreshold: scored.filter(({ diagnosticPositive }) => diagnosticPositive).length,
    minimum: scores[0] ?? null, median: scores.length ? (scores[mid] + scores[Math.floor((scores.length - 1) / 2)]) / 2 : null,
    maximum: scores.at(-1) ?? null };
}

function markSummary(rows) {
  const checked = rows.filter(({ identityEvidence }) => typeof identityEvidence?.oracleMarkPresent === 'boolean');
  const exactMarkReads = checked.filter(({ identityEvidence }) => identityEvidence.oracleMarkPresent).length;
  return { planned: rows.length, checked: checked.length, exactMarkReads, exactMarkReadRate: checked.length ? exactMarkReads / checked.length : null };
}

function summarize(rows, captures) {
  const evaluation = rows.filter(({ role }) => role === 'evaluation');
  const sceneEvaluation = captures.filter(({ role }) => role === 'evaluation');
  const targetRois = evaluation.filter(({ oracleIdentity }) => oracleIdentity === 'target');
  const lookalikeRois = evaluation.filter(({ oracleIdentity }) => oracleIdentity === 'lookalike');
  const targets = scoreSummary(targetRois), lookalikes = scoreSummary(lookalikeRois);
  const recordedPositive = sceneEvaluation.filter(({ targetPresent, uiAlert }) => targetPresent && uiAlert != null);
  const recordedNegative = sceneEvaluation.filter(({ targetPresent, uiAlert }) => !targetPresent && uiAlert != null);
  const recordedMark = sceneEvaluation.filter(({ uiMarkAdvisory }) => uiMarkAdvisory != null);
  const positiveMark = recordedMark.filter(({ targetPresent }) => targetPresent);
  const negativeMark = recordedMark.filter(({ targetPresent }) => !targetPresent);
  const paired = sceneEvaluation.filter(({ pairedScoreMargin }) => finite(pairedScoreMargin));
  return { diagnosticRois: { targets, lookalikes,
    separation: finite(targets.minimum) && finite(lookalikes.maximum) ? targets.minimum - lookalikes.maximum : null },
  diagnosticOcr: { targets: markSummary(targetRois), lookalikes: markSummary(lookalikeRois) },
  pairedCaptures: { recorded: paired.length, targetAboveLookalikes: paired.filter(({ pairedScoreMargin }) => pairedScoreMargin > 0).length },
  uiCaptures: { positiveRecorded: recordedPositive.length, positiveAlerts: recordedPositive.filter(({ uiAlert }) => uiAlert).length,
    positiveLocalizedAlerts: recordedPositive.filter(({ uiAlert, localized }) => uiAlert && localized === true).length,
    positiveMislocalizedAlerts: recordedPositive.filter(({ uiAlert, localized }) => uiAlert && localized === false).length,
    positiveUnlocalizedAlerts: recordedPositive.filter(({ uiAlert, localized }) => uiAlert && localized == null).length,
    negativeRecorded: recordedNegative.length, negativeAlerts: recordedNegative.filter(({ uiAlert }) => uiAlert).length,
    nativeDecisionMismatches: sceneEvaluation.filter(({ uiNativeMismatch }) => uiNativeMismatch).length,
    unavailableOrInconsistent: sceneEvaluation.filter(({ uiAlert }) => uiAlert == null).length },
  markAdvisories: { positiveRecorded: positiveMark.length, positiveAdvisories: positiveMark.filter(({ uiMarkAdvisory }) => uiMarkAdvisory).length,
    positiveLocalizedAdvisories: positiveMark.filter(({ uiMarkAdvisory, advisoryLocalized }) => uiMarkAdvisory && advisoryLocalized === true).length,
    positiveMislocalizedAdvisories: positiveMark.filter(({ uiMarkAdvisory, advisoryLocalized }) => uiMarkAdvisory && advisoryLocalized === false).length,
    negativeRecorded: negativeMark.length, negativeAdvisories: negativeMark.filter(({ uiMarkAdvisory }) => uiMarkAdvisory).length,
    nativeDecisionMismatches: sceneEvaluation.filter(({ uiMarkNativeMismatch }) => uiMarkNativeMismatch).length,
    expectedMarkTextMismatches: sceneEvaluation.filter(({ uiMarkTextMismatch }) => uiMarkTextMismatch).length,
    unavailableOrInconsistent: sceneEvaluation.filter(({ uiMarkAdvisory }) => uiMarkAdvisory == null).length },
  excludedControls: captures.filter(({ role }) => role === 'control').length,
  excludedUncertain: captures.filter(({ role }) => role === 'uncertain').length };
}

export function analyzeIdentityReplay(dataset, reports, threshold = 0.82) {
  if (!finite(threshold) || threshold < -1 || threshold > 1) throw new Error('Diagnostic threshold must be between -1 and 1.');
  const paths = new Set(reports.map((path) => resolve(path)));
  if (!paths.size) throw new Error('Provide at least one Android replay report.');
  const caseIds = new Set(dataset.cases.map(({ id }) => id));
  const runs = [...paths].map((path) => {
    const raw = readFileSync(path);
    const input = JSON.parse(raw.toString('utf8').replace(/^\ufeff/, ''));
    if (input.mode !== 'photo-replay' || !Array.isArray(input.results)) throw new Error(`${basename(path)} is not a photo replay report.`);
    const results = new Map();
    for (const row of input.results.filter(({ case: item }) => item)) {
      if (!caseIds.has(row.case.id) || results.has(row.case.id)) throw new Error(`Unexpected or duplicate identity case ${row.case.id}.`);
      results.set(row.case.id, row);
    }
    const rows = dataset.cases.map((item) => {
      const { id, sessionId, recordingId, captureId, datasetSplit, role, targetPresent, oracleIdentity, oracleRegion, label, scene, saved } = item;
      return { id, sessionId, recordingId, captureId, datasetSplit, role, targetPresent, oracleIdentity: oracleIdentity ?? null, oracleRegion,
        label, ...(item.source ? { source: item.source } : {}), fixtureSha256: scene.sha256, referenceSha256: saved.sha256,
        ...identityReply(item, results.get(id), threshold) };
    });
    const captures = groups(rows, captureKey).map(captureResult);
    const summaryBy = (key, fields) => groups(rows, key).map((group) => ({
      ...Object.fromEntries(fields.map((field) => [field, group[0][field]])),
      ...summarize(group, captures.filter((capture) => key(capture) === key(group[0]))),
    }));
    return { report: basename(path), reportSha256: createHash('sha256').update(raw).digest('hex'), manifest: input.manifest?.name,
      app: input.app ?? {}, rows, captures,
      bySplit: summaryBy(({ datasetSplit }) => datasetSplit, ['datasetSplit']),
      bySession: summaryBy(({ sessionId }) => sessionId, ['sessionId', 'datasetSplit']),
      byRecording: summaryBy(({ sessionId, recordingId }) => JSON.stringify([sessionId, recordingId]), ['sessionId', 'recordingId', 'datasetSplit']) };
  });
  return { schemaVersion: 1, dataset: dataset.id, description: dataset.description, diagnosticThreshold: threshold,
    method: { diagnosticThresholdChangesAppDecision: false, minimumTargetCoverage: 0.50, minimumCropOverlap: 0.20,
      pairedScoreMargin: 'Lowest target ROI score minus highest lookalike ROI score for one capture.',
      uiUnit: 'One recorded decision per capture. Repeated regions that disagree are reported separately.',
      visibleMarkAdvisory: 'The app may highlight a visible exact mark as an advisory. A possible photo match takes priority.',
      diagnosticOcr: 'Exact expected-mark reads among checked annotated regions. These diagnostic crops are separate from app decisions.',
      exclusions: 'Controls and uncertain captures are shown in raw rows and excluded from outcome totals.' }, runs };
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  const usage = `Usage: node scripts/identity-eval.mjs prepare --dataset DATASET.json --output REPLAY.json
       node scripts/identity-eval.mjs analyze --dataset DATASET.json --report ANDROID.json [--report ANDROID.json ...] --output SCORES.json [--threshold 0.82]
Use the prepared replay with scripts/android-smoke.mjs. Each dataset case records a capture identity, a labeled diagnostic region, and whole-frame target presence.`;
  if (!command || ['-h', '--help'].includes(command)) { console.log(usage); return; }
  const { values } = parseArgs({ args, options: { dataset: { type: 'string' }, output: { type: 'string' },
    report: { type: 'string', multiple: true }, threshold: { type: 'string' } } });
  if (!values.dataset || !values.output || !['prepare', 'analyze'].includes(command)) throw new Error(usage);
  if (values.threshold !== undefined && !text(values.threshold)) throw new Error('Provide a numeric diagnostic threshold.');
  const inputs = [values.dataset, ...(values.report ?? [])].map((path) => resolve(path));
  if (inputs.includes(resolve(values.output))) throw new Error('Choose an output path other than the input files.');
  const dataset = readIdentityDataset(values.dataset);
  const data = command === 'prepare' ? prepareIdentityReplay(dataset, values.output)
    : analyzeIdentityReplay(dataset, values.report ?? [], values.threshold === undefined ? 0.82 : Number(values.threshold));
  writeJson(values.output, data);
  console.log(command === 'prepare' ? `Prepared ${data.length} labeled diagnostic replays.` : `Analyzed ${data.runs.length} Android replay reports.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
