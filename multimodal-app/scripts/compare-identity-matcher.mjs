import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { analyzeIdentityReplay, readIdentityDataset } from './identity-eval.mjs';

const require = createRequire(import.meta.url);
const imageSize = 224;
const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];
const pixelCount = imageSize ** 2;
const criteria = ['mobileNet', 'dinoWholeCrop', 'dinoCentralPatches'];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function tensorData(image, box) {
  const { width, height, data } = image.bitmap;
  const pixels = new Float32Array(3 * pixelCount);
  for (let y = 0; y < imageSize; y++) {
    const sourceY = Math.max(0, Math.min(height - 1, (box.y + box.height * (y + 0.5) / imageSize) * height - 0.5));
    const top = Math.floor(sourceY), bottom = Math.min(height - 1, top + 1), dy = sourceY - top;
    for (let x = 0; x < imageSize; x++) {
      const sourceX = Math.max(0, Math.min(width - 1, (box.x + box.width * (x + 0.5) / imageSize) * width - 0.5));
      const left = Math.floor(sourceX), right = Math.min(width - 1, left + 1), dx = sourceX - left;
      for (let channel = 0; channel < 3; channel++) {
        const upper = data[4 * (top * width + left) + channel] * (1 - dx) + data[4 * (top * width + right) + channel] * dx;
        const lower = data[4 * (bottom * width + left) + channel] * (1 - dx) + data[4 * (bottom * width + right) + channel] * dx;
        pixels[channel * pixelCount + y * imageSize + x] = ((upper * (1 - dy) + lower * dy) / 255 - mean[channel]) / deviation[channel];
      }
    }
  }
  return pixels;
}

function unitVector(values) {
  let sum = 0;
  for (const value of values) sum += value ** 2;
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('The visual model returned an invalid feature vector.');
  return values.map((value) => value / norm);
}

function cosine(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function features(result) {
  const { data, dims } = result.last_hidden_state;
  const [, tokens, width] = dims;
  const side = Math.sqrt(tokens - 1);
  if (dims[0] !== 1 || !Number.isInteger(side)) throw new Error('Expected one image with a class token and a square patch grid.');
  const patches = [];
  const firstColumn = Math.floor(side / 4);
  for (let y = 0; y < side; y++) {
    for (let x = firstColumn; x < side - firstColumn; x++) {
      const offset = (1 + y * side + x) * width;
      patches.push(unitVector(data.slice(offset, offset + width)));
    }
  }
  return { whole: unitVector(data.slice(0, width)), patches };
}

function patchScore(query, saved) {
  let total = 0;
  for (const patch of query.patches) {
    let best = -1;
    for (const reference of saved.patches) best = Math.max(best, cosine(patch, reference));
    total += best;
  }
  return total / query.patches.length;
}

function aligns(box, target) {
  const x = Math.min(box.x + box.width, target.x + target.width) - Math.max(box.x, target.x);
  const y = Math.min(box.y + box.height, target.y + target.height) - Math.max(box.y, target.y);
  const overlap = Math.max(0, x) * Math.max(0, y);
  return overlap >= 0.5 * target.width * target.height && overlap >= 0.2 * box.width * box.height;
}

function compareOracle(rows, key) {
  const target = rows.filter((row) => row.identity === 'target').map((row) => row[key]);
  const lookalike = rows.filter((row) => row.identity === 'lookalike').map((row) => row[key]);
  if (!target.length || !lookalike.length) return { targets: target.length, lookalikes: lookalike.length };
  const strongestLookalike = Math.max(...lookalike);
  let correctPairs = 0;
  for (const left of target) {
    for (const right of lookalike) correctPairs += left > right ? 1 : left === right ? 0.5 : 0;
  }
  return { targets: target.length, lookalikes: lookalike.length, targetRange: [Math.min(...target), Math.max(...target)],
    lookalikeRange: [Math.min(...lookalike), strongestLookalike], auc: correctPairs / (target.length * lookalike.length),
    targetsAboveAllLookalikes: target.filter((score) => score > strongestLookalike).length };
}

function compareWinners(rows, key) {
  const target = rows.filter((row) => row.targetPresent);
  const negatives = rows.filter((row) => !row.targetPresent);
  const usable = target.filter((row) => row.winners[key].localized);
  const wrong = rows.filter((row) => !row.winners[key].localized);
  const strongestWrong = Math.max(...wrong.map((row) => row.winners[key].score));
  return { targets: target.length, negatives: negatives.length, usableWinner: usable.length,
    cleanlyRankedWinner: usable.filter((row) => row.winners[key].score > strongestWrong).length,
    strongestWrongScore: Number.isFinite(strongestWrong) ? strongestWrong : null };
}

async function main() {
  const options = Object.fromEntries(['dataset', 'report', 'model', 'runtime', 'reference-case', 'output']
    .map((key) => [key, { type: 'string' }]));
  const { values } = parseArgs({ options });
  if (Object.keys(values).length !== Object.keys(options).length) {
    throw new Error('Usage: node scripts/compare-identity-matcher.mjs --dataset DATASET --report ANDROID_REPORT --model ONNX --runtime ORT_NODE_DIRECTORY --reference-case ID --output JSON');
  }

  const dataset = readIdentityDataset(values.dataset);
  const baseline = analyzeIdentityReplay(dataset, [values.report]).runs[0];
  const selected = dataset.cases.find((item) => item.id === values['reference-case'] && item.oracleIdentity === 'target' &&
    item.role === 'control' && item.datasetSplit === 'development');
  if (!selected) throw new Error('Select an enrollment image labeled as a development target control.');
  const raw = JSON.parse(readFileSync(values.report, 'utf8'));
  const android = new Map(raw.results.filter((row) => row.case).map((row) => [row.case.id, row]));
  const ort = require(resolve(values.runtime));
  const Jimp = require('jimp-compact');
  const startTime = performance.now();
  const modelSha256 = hash(readFileSync(values.model));
  const session = await ort.InferenceSession.create(resolve(values.model), { intraOpNumThreads: 4, interOpNumThreads: 1 });
  const inferenceTimes = [];
  const encode = async (image, region) => {
    const data = new ort.Tensor('float32', tensorData(image, region), [1, 3, imageSize, imageSize]);
    const started = performance.now();
    const result = await session.run({ pixel_values: data });
    inferenceTimes.push(performance.now() - started);
    return features(result);
  };
  const reference = await encode(await Jimp.read(selected.scene.path), selected.oracleRegion);
  const oracleRows = [], sceneRows = [];
  const inputGroups = new Map();
  for (const item of dataset.cases) {
    const key = JSON.stringify([item.sessionId, item.recordingId, item.captureId]);
    const group = inputGroups.get(key) ?? [];
    group.push(item);
    inputGroups.set(key, group);
  }
  const dinoScores = async (image, box) => {
    const encoded = await encode(image, box);
    return { dinoWholeCrop: cosine(encoded.whole, reference.whole), dinoCentralPatches: patchScore(encoded, reference) };
  };

  for (const items of inputGroups.values()) {
    const [first] = items;
    const baselineScene = android.get(first.id)?.backendDetails;
    if (!baselineScene?.candidates?.length) throw new Error('Missing verified proposal list for ' + first.id);
    const image = await Jimp.read(first.scene.path);
    for (const item of items) {
      const diagnostic = baseline.rows.find(({ id }) => id === item.id);
      if (!Number.isFinite(diagnostic.diagnosticScore)) throw new Error('Missing verified region score for ' + item.id);
      oracleRows.push({ id: item.id, fixtureSha256: item.scene.sha256, datasetSplit: item.datasetSplit,
        role: item.role, identity: item.oracleIdentity ?? null, region: item.oracleRegion, mobileNet: diagnostic.diagnosticScore,
        ...await dinoScores(image, item.oracleRegion), ...(item.source ? { source: item.source } : {}) });
    }

    const targets = items.filter((item) => item.oracleIdentity === 'target').map((item) => item.oracleRegion);
    const candidates = [];
    for (const box of baselineScene.candidates) {
      candidates.push({ box, mobileNet: box.score, localized: targets.some((target) => aligns(box, target)),
        ...await dinoScores(image, box) });
    }
    const winners = Object.fromEntries(criteria.map((key) => {
      const best = candidates.reduce((winner, candidate) => candidate[key] > winner[key] ? candidate : winner);
      return [key, { box: best.box, score: best[key], localized: best.localized }];
    }));
    sceneRows.push({ id: first.captureId, datasetSplit: first.datasetSplit, role: first.role, targetPresent: first.targetPresent,
      fixtureSha256: first.scene.sha256, ...(first.source ? { source: first.source } : {}), candidates, winners });
    console.log(`${sceneRows.length}/${inputGroups.size} ${first.captureId} (${candidates.length} proposals)`);
  }

  const bySplit = {};
  const splits = new Set(sceneRows.map((row) => row.datasetSplit));
  for (const split of splits) {
    const eligible = (row) => row.datasetSplit === split && row.role === 'evaluation' && row.fixtureSha256 !== selected.scene.sha256;
    const oracle = oracleRows.filter(eligible), scenes = sceneRows.filter(eligible);
    bySplit[split] = Object.fromEntries(criteria.map((key) => [key,
      { labeledCrops: compareOracle(oracle, key), existingProposals: compareWinners(scenes, key) }]));
  }
  const sorted = inferenceTimes.sort((a, b) => a - b);
  await session.release();
  writeFileSync(values.output, JSON.stringify({ dataset: dataset.id, modelSha256, baselineReportSha256: baseline.reportSha256,
    reference: { id: selected.id, file: selected.file, sha256: selected.scene.sha256, region: selected.oracleRegion },
    methods: { dinoWholeCrop: 'Cosine similarity between the class tokens of candidate and saved crops.',
      dinoCentralPatches: 'Mean of best reference patch similarities for the query patches in the middle half of the crop.',
      targetsAboveAllLookalikes: 'Descriptive separation on the same labeled crops.',
      cleanlyRankedWinner: 'Useful winner scoring above all wrong-location and negative-scene winners on this split.' },
    cpuTimingMs: { inferenceMedian: sorted[Math.floor(sorted.length / 2)], inferenceCount: sorted.length,
      total: performance.now() - startTime }, bySplit, oracleRows, sceneRows }, null, 2) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
