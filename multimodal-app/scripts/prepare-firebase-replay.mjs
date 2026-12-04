import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync,
  statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { readReplayCases } from './android-smoke.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\ufeff/, ''));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function fingerprint(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function checkedCases(manifest, manifestHash) {
  if (sha256(readFileSync(manifest)) !== manifestHash) {
    throw new Error('Replay manifest digest differs from the verified experiment: ' + basename(manifest));
  }
  return readReplayCases(manifest);
}

function selectSuite(suite, root) {
  if (suite === 'smoke') {
    const asset = join(appRoot, 'assets/images/icon.png');
    const image = readFileSync(asset);
    const fixture = { path: asset, name: 'archangel-icon.png',
      provenance: { bytes: image.length, sha256: sha256(image) } };
    return {
      variant: 'D1',
      cases: [{ details: { id: 'icon-replay', mode: 'item', request: 'Find my test icon',
        scene: fixture, reference: fixture, expected: /^(?:Possible photo match|No confident photo match)/i, provenance: {} },
      present: true, expectedSha: fixture.provenance.sha256,
      frame: { kind: 'bundled-synthetic-control', description: 'Identical icon inputs for a replay-path check' } }],
    };
  }

  if (suite === 'd1') {
    const folder = join(root, 'wording');
    const provenance = readJson(join(folder, 'wording-provenance.json'));
    const labels = new Map(provenance.comparison.filter((pair) => pair.lane === 'd1')
      .flatMap((pair) => pair.cases.map((id) => [id, pair])));
    const cases = checkedCases(join(folder, 'd1-wording.json'), provenance.manifests['d1-wording.json'])
      .map((details) => {
        const pair = labels.get(details.id);
        if (!pair || details.reference?.provenance.sha256 !== pair.reference?.sha256) {
          throw new Error('D1 replay reference differs from the audited pair: ' + details.id);
        }
        return { details, present: pair.targetPresent, expectedSha: pair.scene.sha256, frame: pair.source };
      });
    if (cases.length !== labels.size) throw new Error('D1 wording fixtures are incomplete.');
    return { variant: 'D1', cases };
  }

  const folder = join(root, 'wording-balanced');
  const provenance = readJson(join(folder, 'wording-balanced-provenance.json'));
  const labels = new Map(provenance.pairs.flatMap((pair) => pair.cases.map((id) => [id, pair])));
  const cases = provenance.lanes.flatMap((lane) =>
    checkedCases(join(folder, lane.file), lane.sha256).map((details) => {
      const pair = labels.get(details.id);
      if (!pair) throw new Error('Visual case is missing ground truth: ' + details.id);
      return { details, present: pair.groundTruth.targetPresent, expectedSha: pair.fixture.sha256, frame: pair.source };
    }));
  if (cases.length !== labels.size) throw new Error('Balanced visual fixtures are incomplete.');
  return { variant: 'V3', cases };
}

const visualWeightPlan = [
  { id: 'qwen35_08', file: 'Qwen3.5-0.8B-Q4_K_M.gguf', bytes: 532517120,
    sha256: 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517' },
  { id: 'qwen35_08', file: 'mmproj-F16.gguf', bytes: 204987232,
    sha256: '56e4c6cfe73b0c82e3e82bc518d7591997e61d81f723fc41a586f4fa69ea2453' },
];

function zip(staging, archive, entries) {
  const tar = process.platform === 'win32' ? 'tar.exe' : 'bsdtar';
  const result = spawnSync(tar, ['-a', '-c', '-f', archive, '-C', staging, ...entries], { encoding: 'utf8' });
  if (result.error) throw new Error('Preparing the archive requires bsdtar: ' + result.error.message);
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'Could not create the replay ZIP.');
  const list = spawnSync(tar, ['-t', '-f', archive], { encoding: 'utf8' });
  if (list.status !== 0 || JSON.stringify(list.stdout.trim().split(/\r?\n/).sort()) !== JSON.stringify([...entries].sort())) {
    throw new Error('The replay ZIP contains unexpected entries.');
  }
}

async function main() {
  const { values } = parseArgs({
    options: { suite: { type: 'string' }, output: { type: 'string' }, 'evidence-root': { type: 'string' } },
  });
  if (!['smoke', 'd1', 'v3'].includes(values.suite) || !values.output) {
    throw new Error('Usage: node scripts/prepare-firebase-replay.mjs --suite smoke|d1|v3 --output NEW_DIRECTORY [--evidence-root PATH]');
  }
  const root = resolve(values['evidence-root'] ?? join(appRoot, '.android-sdk/archangel-test-user/stanley-next'));
  const output = resolve(values.output);
  const { variant, cases } = selectSuite(values.suite, root);
  const models = variant === 'V3' ? visualWeightPlan : [];
  const modelsForUpload = [];
  for (const model of models) {
    const path = join(root, 'weights', 'V3', model.file);
    const recorded = await fingerprint(path);
    if (recorded.bytes !== model.bytes || recorded.sha256 !== model.sha256) {
      throw new Error('Visual model does not match its pinned digest: ' + model.file);
    }
    modelsForUpload.push({ ...model, path });
  }

  const history = new Set();
  const files = new Map();
  const stagedCases = cases.map(({ details, present, expectedSha, frame }) => {
    if (typeof present !== 'boolean' || details.scene.provenance.sha256 !== expectedSha ||
        history.has(details.id) || details.mode !== 'item') throw new Error('Invalid replay case: ' + details.id);
    history.add(details.id);
    const { id, mode, request, scene, reference, references, oracleRegion, referenceMarkRegion } = details;
    const assets = {};
    for (const asset of [scene, ...(reference ? [reference] : references ?? [])]) {
      if (!files.has(asset.name)) {
        const bytes = readFileSync(asset.path);
        if (bytes.length !== asset.provenance.bytes || sha256(bytes) !== asset.provenance.sha256) {
          throw new Error('Staged image differs from verified input: ' + asset.name);
        }
        files.set(asset.name, asset.path);
      }
      assets[asset.name] = { bytes: asset.provenance.bytes, sha256: asset.provenance.sha256 };
    }
    const input = { file: scene.name, mode, request,
      reference: reference?.name, references: references?.map((asset) => asset.name),
      oracleRegion, referenceMarkRegion };
    return { id, targetPresent: present, frame, timeoutMs: variant === 'V3' ? 240_000 : 60_000,
      expectedPattern: details.expected?.source, input, assets };
  });

  mkdirSync(output);
  const staging = mkdtempSync(join(tmpdir(), 'archangel-replay-'));
  const stagedPaths = [];
  const archive = join(output, 'replay-suite.zip');
  try {
    const stagedManifest = join(staging, 'suite.json');
    writeFileSync(stagedManifest, JSON.stringify({ schemaVersion: 1, variant, cases: stagedCases, models }, null, 2));
    stagedPaths.push(stagedManifest);
    for (const [name, source] of files) {
      const destination = join(staging, name);
      copyFileSync(source, destination);
      stagedPaths.push(destination);
    }
    zip(staging, archive, ['suite.json', ...files.keys()]);
    const archiveFingerprint = await fingerprint(archive);
    writeFileSync(join(output, 'upload-plan.json'), JSON.stringify({
      schemaVersion: 1, suite: values.suite, variant, caseCount: stagedCases.length,
      source: values.suite === 'smoke' ? 'bundled-control' : 'provided-room-fixtures',
      archive: { file: basename(archive), ...archiveFingerprint }, models: modelsForUpload,
    }, null, 2) + '\n');
    console.log(variant + ' ' + values.suite + ' suite, ' + stagedCases.length + ' cases, ' +
      statSync(archive).size + ' bytes, SHA-256 ' + archiveFingerprint.sha256);
  } finally {
    for (const path of stagedPaths) unlinkSync(path);
    rmdirSync(staging);
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

