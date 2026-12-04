import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';

import { findChoice, findTab, parseDevices, parseHierarchy, readInstalledApp, readReplayCases, replayPhotos,
  runAndroidChecks } from './android-smoke.mjs';
import { createBlankScene } from './prepare-blank-replay.mjs';

const blankSceneDirectory = mkdtempSync(join(tmpdir(), 'archangel-blank-scene-'));
const blankScene = join(blankSceneDirectory, 'blank-scene.png');
const blankSceneBytes = createBlankScene();
writeFileSync(blankScene, blankSceneBytes);
const blankSceneDigest = createHash('sha256').update(blankSceneBytes).digest('hex');

after(() => {
  unlinkSync(blankScene);
  rmdirSync(blankSceneDirectory);
});

test('ADB discovery distinguishes booted, unauthorized, and offline transports', () => {
  const output = 'List of devices attached\r\nemulator-5554\tdevice product:sdk\r\n' +
    'test-phone unauthorized\r\nold-emulator offline\r\nother no permissions (missing udev rules)\r\n';
  assert.deepEqual(parseDevices(output).map(({ state }) => state), ['device', 'unauthorized', 'offline', 'no permissions']);
});

test('choice matching selects the visible Yes belonging to the intended field', () => {
  const nodes = parseHierarchy(`<hierarchy>
    <node bounds="[0,0][400,800]">
      <node><node text="Wrong field" bounds="[0,40][400,75]" />
        <node content-desc="Yes" clickable="true" bounds="[0,80][100,120]" /></node>
      <node><node text="Complete &amp; save?" bounds="[0,210][400,245]" />
        <node><node content-desc="Yes" clickable="true" bounds="[0,250][100,290]" /></node></node>
      <node><node text="Visible &#x2014; no" bounds="[0,400][400,435]" /></node>
    </node></hierarchy>`);
  assert.equal(nodes.at(-1).attrs.text, 'Visible — no');
  assert.deepEqual(findChoice(nodes, 'Complete & save?', 'Yes')?.bounds, [0, 250, 100, 290]);
  assert.equal(findChoice(nodes, 'Other field', 'Yes'), undefined);
});

test('tab matching recognizes the icon glyph in the Android accessibility label', () => {
  const nodes = parseHierarchy(`<hierarchy><node text="Memory" bounds="[0,0][400,45]" />
    <node content-desc="&#xe1a1;, Memory" clickable="true" bounds="[100,720][200,800]" /></hierarchy>`);
  assert.deepEqual(findTab(nodes, 'Memory')?.bounds, [100, 720, 200, 800]);
});

test('photo replay validates unique IDs and preserves the source bytes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-replay-test-'));
  const manifest = join(directory, 'cases.json');
  const fixture = { id: 'empty-scene', file: blankScene, request: 'Find my Stanley Cup', expectedPattern: 'could not' };
  try {
    writeFileSync(manifest, JSON.stringify([fixture]));
    const [result] = readReplayCases(manifest);
    assert.equal(result.scene.name, `scene-${blankSceneDigest}.png`);
    assert.equal(result.scene.path, blankScene);
    assert.equal(readFileSync(result.scene.path).subarray(1, 4).toString(), 'PNG');
    assert.ok(result.expected.test('I could not find the cup'));
    writeFileSync(manifest, JSON.stringify([fixture, fixture]));
    assert.throws(() => readReplayCases(manifest), /unique nonempty IDs/);
  } finally {
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});

test('replay provenance records fixture and reference fingerprints and bounded video metadata', () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-replay-provenance-'));
  const manifest = join(directory, 'cases.json');
  const photo = join(directory, 'fixture.png');
  const source = { kind: 'video-frame', video: { name: 'source.mp4', bytes: 120, sha256: 'b'.repeat(64) },
    requestedSeconds: 1.5, frameSeconds: 1.52 };
  const fixture = { id: 'video-scene', file: photo, mode: 'scene', reference: 'fixture.png', source };
  try {
    writeFileSync(photo, blankSceneBytes);
    writeFileSync(manifest, JSON.stringify([fixture]));
    const [result] = readReplayCases(manifest);
    const fingerprint = { path: 'fixture.png', bytes: blankSceneBytes.length, sha256: blankSceneDigest };
    assert.deepEqual(result.provenance, { id: 'video-scene', mode: 'scene', request: null, expectedPattern: null,
      fixture: fingerprint, reference: fingerprint, source });
    assert.equal(result.reference.name, `reference-${blankSceneDigest}.png`);
    writeFileSync(manifest, JSON.stringify([{ ...fixture, source: { ...source, video: { ...source.video, name: photo } } }]));
    assert.throws(() => readReplayCases(manifest), /invalid video frame provenance/);
    for (const photoSource of [{ kind: 'public-sample', url: 'https://example.com/photo.png' },
      { kind: 'synthetic', label: 'Blank scene' }]) {
      writeFileSync(manifest, JSON.stringify([{ ...fixture, source: photoSource }]));
      assert.deepEqual(readReplayCases(manifest)[0].provenance.source, photoSource);
    }
  } finally {
    unlinkSync(photo);
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});

test('replay records distinct reference files and keeps the human region separate from the image', () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-replay-regions-'));
  const manifest = join(directory, 'cases.json');
  const second = join(directory, 'second.png');
  const oracleRegion = { x: 0.2, y: 0.1, width: 0.3, height: 0.6 };
  const testCase = { id: 'diagnostic', file: blankScene, request: 'Find my cup', references: [blankScene, second], oracleRegion, oracleIdentity: 'lookalike' };
  try {
    writeFileSync(second, blankSceneBytes);
    writeFileSync(manifest, JSON.stringify([testCase]));
    const [result] = readReplayCases(manifest);
    assert.deepEqual(result.references.map(({ name }) => name), [1, 2].map((index) => `reference-${index}-${blankSceneDigest}.png`));
    assert.ok(result.provenance.references.every(({ sha256 }) => sha256 === blankSceneDigest));
    assert.deepEqual(result.provenance.oracleRegion, oracleRegion);
    assert.equal(result.provenance.oracleIdentity, 'lookalike');
    writeFileSync(manifest, JSON.stringify([{ ...testCase, oracleRegion: { ...oracleRegion, x: 0.9 } }]));
    assert.throws(() => readReplayCases(manifest), /normalized region inside the scene/);
    writeFileSync(manifest, JSON.stringify([{ ...testCase, oracleRegion: undefined }]));
    assert.throws(() => readReplayCases(manifest), /labeled region/);
  } finally {
    unlinkSync(second);
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});

test('replay validates and records the first reference mark and ordered tracking fixtures', () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-replay-tracking-'));
  const manifest = join(directory, 'cases.json');
  const referenceMarkRegion = { x: 0.2, y: 0.1, width: 0.3, height: 0.6 };
  const trackingFrames = [{ file: blankScene, atMs: 120, expectedStatus: 'tracked' }, { file: blankScene, atMs: 250, expectedStatus: 'lost' }];
  const lastSightingQuestion = { request: 'Where was it last seen?', expectedPattern: 'previous test frame' };
  const fixture = { id: 'tracking', file: blankScene, reference: blankScene,
    referenceMarkRegion, trackingFrames, lastSightingQuestion, request: 'Find my cup' };
  const load = (value) => {
    writeFileSync(manifest, JSON.stringify([value]));
    return readReplayCases(manifest)[0];
  };
  try {
    const replay = load(fixture);
    assert.deepEqual(replay.provenance.referenceMarkRegion, referenceMarkRegion);
    assert.deepEqual(replay.provenance.trackingFrames.map(({ atMs, expectedStatus, fixture }) => [atMs, expectedStatus, fixture.sha256]),
      [[120, 'tracked', blankSceneDigest], [250, 'lost', blankSceneDigest]]);
    assert.notEqual(replay.trackingFrames[0].photo.name, replay.trackingFrames[1].photo.name);
    assert.deepEqual(replay.provenance.lastSightingQuestion, { ...lastSightingQuestion, expectedBackend: 'offline' });
    assert.throws(() => load({ ...fixture, trackingFrames: [trackingFrames[0]] }), /after an expected tracking loss/);
    assert.throws(() => load({ ...fixture, lastSightingQuestion: { request: 'What does that mean?' } }),
      /lastSightingQuestion request and expectedPattern/);
    assert.throws(() => load({ ...fixture, reference: undefined }), /saved reference for referenceMarkRegion/);
    assert.throws(() => load({ ...fixture, referenceMarkRegion: { ...referenceMarkRegion, x: 0.9 } }), /inside the first reference photo/);
    assert.throws(() => load({ ...fixture, trackingFrames: [{ ...trackingFrames[0], atMs: 0 }] }), /increasing positive atMs/);
    assert.throws(() => load({ ...fixture, trackingFrames: [...trackingFrames].reverse() }), /increasing positive atMs/);
    assert.throws(() => load({ ...fixture, trackingFrames: [] }), /one to four tracking frames/);
  } finally {
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});

test('records the verified installed base APK digest when Android exposes it', () => {
  const packageId = 'com.multimodalapp.exp.b0.replay';
  const base = '/data/app/~~encoded==/com.multimodalapp.exp.b0.replay-token==/base.apk';
  let basePath = base;
  const cmds = [];
  const android = { invoke([, , command]) {
    cmds.push(command);
    if (command.startsWith('dumpsys package')) {
      return { status: 0, stdout: 'Packages:\r\n    versionCode=7 minSdk=24 targetSdk=35\r\n    versionName=1.1.1\r\n' };
    }
    if (command.startsWith('pm path')) {
      return { status: 0, stdout: `package:/data/app/ignored/split.apk\r\npackage:${basePath}\r\n` };
    }
    assert.equal(command, `sha256sum '${base}'`);
    return { status: 0, stdout: `${'a'.repeat(64)}  ${base}\r\n` };
  } };
  assert.deepEqual(readInstalledApp(android, packageId, true), { packageId, versionName: '1.1.1', versionCode: 7,
    apkSha256: 'a'.repeat(64) });
  assert.equal(cmds.length, 3);
  basePath = '/data/app/../../base.apk';
  assert.deepEqual(readInstalledApp(android, packageId, true), { packageId, versionName: '1.1.1', versionCode: 7 });
  assert.equal(cmds.length, 5);
});

test('replay records actual app output and stages the bytes named by provenance', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-replay-results-'));
  const screens = join(directory, 'screens');
  mkdirSync(screens);
  const manifest = join(directory, 'cases.json');
  const photo = join(directory, 'fixture.png');
  const differentPhoto = join(directory, 'different.png');
  const differentBytes = Buffer.concat([blankSceneBytes, Buffer.from('different staged fixture')]);
  const fixture = { file: 'fixture.png', request: 'Find my Stanley Cup' };
  const results = [];
  const staged = [];
  const stagedManifests = [];
  const outputs = ['I could not find the cup', 'I see a bottle', 'A table is visible',
    'Replay error: Download the model', 'Possible photo match for stanley cup.'];
  const previewFailure = outputs.length - 1;
  const app = { packageId: 'com.multimodalapp.exp.b0.replay', versionName: '1.1.1', versionCode: 7 };
  let launches = 0;
  const android = {
    shell(command) {
      if (command.includes('cat cache/archangel-replay/result.json')) return '{"inferenceMs":42}';
    },
    invoke(args) {
      if (args[0] === 'exec-out') return { status: 0, stdout: staged.at(-1).bytes };
    },
    launch() { launches += 1; }, tap() {}, tapNode() {}, back() {}, see() {},
    run([, path]) {
      if (path.endsWith('.png')) staged.push({ name: basename(path), bytes: readFileSync(path) });
      else if (basename(path) === 'input.json') stagedManifests.push(JSON.parse(readFileSync(path, 'utf8')));
    },
    locate(select, description) {
      const build = '<node text="Build B0 · app 1.1.1" bounds="[0,0][100,40]" />';
      const replay = '<node text="Replay test photo" clickable="true" bounds="[0,40][100,80]" />';
      const analyze = '<node text="Analyze test photo" clickable="true" bounds="[0,40][100,80]" />';
      const resultId = results.length === previewFailure ? 'archangel-replay-preview-error' : 'archangel-replay-result';
      const result = () => `<node resource-id="${resultId}" text="${outputs[results.length]}" bounds="[0,0][100,40]" />`;
      const xml = description === 'the Replay test photo button' ? `${build}${replay}`
        : description === 'the staged photo or a setup error' ? analyze : result();
      const selected = select(parseHierarchy(xml));
      assert.ok(selected, description);
      return selected;
    },
  };
  try {
    writeFileSync(photo, blankSceneBytes);
    writeFileSync(differentPhoto, differentBytes);
    writeFileSync(manifest, JSON.stringify([
      { ...fixture, id: 'pass', expectedPattern: 'could not' },
      { ...fixture, id: 'fail', file: 'different.png', expectedPattern: 'could not' },
      { ...fixture, id: 'observed' },
      { ...fixture, id: 'blocked', expectedPattern: 'could not' },
      { ...fixture, id: 'preview-failure', expectedPattern: '^Possible photo match' },
    ]));
    const cases = readReplayCases(manifest);
    const check = async (name, action, fields) => results.push({ name, ...fields, ...await action() });
    await replayPhotos(android, app, cases, check, screens);
    assert.deepEqual(results.map(({ status }) => status), ['passed', 'failed', 'observed', 'blocked', 'failed']);
    assert.deepEqual(results.map(({ output }) => output), outputs);
    assert.deepEqual(results.map((result) => result.case), cases.map(({ provenance }) => provenance));
    for (const [index, { screenshot, screenshotError, analysisUiMs, elapsedMs, backendDetails }] of results.entries()) {
      assert.ok(elapsedMs >= analysisUiMs && analysisUiMs >= 0);
      assert.deepEqual(backendDetails, { inferenceMs: 42 });
      if (index === previewFailure) {
        assert.equal(screenshot, undefined);
        assert.match(screenshotError, /staged photo preview/);
      } else {
        assert.deepEqual(readFileSync(join(screens, screenshot.path)), staged[index].bytes);
        assert.equal(screenshot.sha256, cases[index].scene.provenance.sha256);
        assert.equal(screenshot.bytes, staged[index].bytes.length);
      }
    }
    assert.deepEqual(staged.map(({ name }) => name), cases.map(({ scene }) => scene.name));
    assert.deepEqual(stagedManifests.map(({ file }) => file), staged.map(({ name }) => name));
    assert.deepEqual(staged.map(({ bytes }) => bytes), [blankSceneBytes, differentBytes, blankSceneBytes, blankSceneBytes, blankSceneBytes]);
    assert.notEqual(staged[0].name, staged[1].name);
    assert.equal(staged[0].name, staged[2].name);
    assert.equal(launches, 1);
    assert.deepEqual(app, { packageId: 'com.multimodalapp.exp.b0.replay', versionName: '1.1.1', versionCode: 7,
      variant: 'B0', bundleVersion: '1.1.1' });

    writeFileSync(photo, 'Changed fixture');
    await assert.rejects(replayPhotos(android, app, cases, check), /fixture fixture\.png changed/i);
    assert.equal(staged.length, outputs.length);
  } finally {
    for (const { screenshot } of results) if (screenshot) unlinkSync(join(screens, screenshot.path));
    rmdirSync(screens);
    unlinkSync(photo);
    unlinkSync(differentPhoto);
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});

test('confirmed replay records attempted tracking frames and the conversation after a loss', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-replay-track-flow-'));
  const manifest = join(directory, 'cases.json');
  const screens = join(directory, 'screens');
  mkdirSync(screens);
  const results = [], taps = [];
  let staged, frame = 0, clears = 0;
  const reply = 'The tracker last saw cup near the center of the previous test frame.';
  const android = {
    shell(command) {
      if (command.includes('rm -f cache/archangel-replay/result.json')) clears += 1;
      if (command.includes('cat cache/archangel-replay/result.json')) return JSON.stringify({ frame });
    },
    invoke(args) { if (args[0] === 'exec-out') return { status: 0, stdout: blankSceneBytes }; },
    run([, path]) { if (basename(path) === 'input.json') staged = JSON.parse(readFileSync(path, 'utf8')); },
    async tap(label) { taps.push(label); if (label === 'Analyze next frame') frame += 1; },
    async see(pattern) {
      assert.match('Offline saved memories', pattern);
      return { attrs: { text: 'Offline saved memories' } };
    },
    async enter(label, value) {
      assert.equal(label, 'Type a reply');
      assert.equal(value, 'Where was it last seen?');
    },
    launch() {}, tapNode() {},
    locate(select, description, options) {
      if (description === 'the tracking frame result') assert.equal(options?.direction, 'up');
      const node = (text, id, click = false) => `<node text="${text}" resource-id="${id}" clickable="${click}"
        bounds="[0,0][100,40]" />`;
      const xml = {
        'the Replay test photo button': node('Replay test photo', 'replay', true),
        'the staged photo or a setup error': node('Analyze test photo', 'analyze', true),
        'the replay result': node('Possible photo match for cup.', 'archangel-replay-result'),
        'the tracking frame result': node(frame === 1 ? 'Tracking the confirmed item.' : 'Tracking lost.',
          frame === 1 ? 'archangel-replay-track-tracked' : 'archangel-replay-track-lost'),
        'the Archangel debug reply': node(reply, 'archangel-assistant-reply-1-offline'),
      }[description];
      const selected = select(parseHierarchy(xml));
      assert.ok(selected, description);
      return selected;
    },
  };
  try {
    const mark = { x: 0.2, y: 0.1, width: 0.3, height: 0.6 };
    writeFileSync(manifest, JSON.stringify([{ id: 'short-track', file: blankScene, reference: blankScene,
      referenceMarkRegion: mark, request: 'Find my cup', expectedPattern: '^Possible photo match',
      lastSightingQuestion: { request: 'Where was it last seen?', expectedPattern: 'previous test frame' },
      trackingFrames: [120, 250, 400].map((atMs) => ({ file: blankScene, atMs, expectedStatus: atMs === 250 ? 'lost' : 'tracked' })) }]));
    const cases = readReplayCases(manifest);
    const check = async (name, action, fields) => results.push({ name, ...fields, ...await action() });
    await replayPhotos(android, { packageId: 'com.multimodalapp.exp.b0' }, cases, check, screens);
    const [record] = results;
    assert.equal(record.status, 'passed');
    assert.deepEqual(record.tracking.map(({ status }) => status), ['tracked', 'lost', 'skipped']);
    assert.deepEqual(record.tracking.map(({ backendDetails }) => backendDetails?.frame ?? null), [1, 2, null]);
    assert.deepEqual(record.backendDetails, { frame: 0 });
    assert.deepEqual(staged.referenceMarkRegion, mark);
    assert.deepEqual(staged.trackingFrames, cases[0].trackingFrames.map(({ photo, atMs }) => ({ file: photo.name, atMs })));
    assert.deepEqual(taps.slice(1), ['Yes, found it', 'Start tracking', 'Analyze next frame', 'Analyze next frame',
      'Talk about last sighting', 'Pause automatic listening', 'Send typed reply']);
    assert.equal(clears, 3);
    assert.notEqual(record.tracking[0].screenshot.path, record.tracking[1].screenshot.path);
    assert.equal(record.tracking[2].screenshot, undefined);
    assert.equal(record.lastSighting.status, 'passed');
    assert.equal(record.lastSighting.backend, 'offline');
    assert.equal(record.lastSighting.reply, reply);
    assert.equal(typeof record.lastSighting.responseUiMs, 'number');
    assert.match(record.lastSighting.screenshot.path, /last-sighting\.png$/);
  } finally {
    for (const record of results) {
      for (const entry of [record, ...(record.tracking ?? []), record.lastSighting]) {
        if (entry?.screenshot) unlinkSync(join(screens, entry.screenshot.path));
      }
    }
    rmdirSync(screens);
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});

test('runner blocks changes without an explicit dedicated-test opt-in', async () => {
  await assert.rejects(runAndroidChecks({ apk: 'fixture.apk' }), /requires --dedicated/);
  await assert.rejects(runAndroidChecks({ replay: 'fixtures.json' }), /requires --dedicated/);
  await assert.rejects(runAndroidChecks({ probe: true, dedicated: true }), /cannot be combined/);
  await assert.rejects(runAndroidChecks({ dedicated: true, package: 'com.example.other' }), /Archangel package/);
});

test('runner persists blocked outcomes when ADB is unavailable', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-adb-report-'));
  const report = join(directory, 'checks.json');
  const manifest = join(directory, 'replay.json');
  try {
    writeFileSync(manifest, JSON.stringify([{ id: 'blocked-photo', file: blankScene, mode: 'scene' }]));
    const [fixture] = readReplayCases(manifest);
    const result = await runAndroidChecks({ adb: join(directory, 'missing-adb'), report, dedicated: true, replay: manifest });
    assert.equal(result.results[0].status, 'blocked');
    assert.deepEqual(result.manifest, { name: 'replay.json' });
    assert.deepEqual(result.app, { packageId: 'com.multimodalapp.exp.b0' });
    assert.deepEqual(result.results[1], { name: 'Replay blocked-photo', status: 'blocked',
      detail: 'Android target is unavailable.', case: fixture.provenance, output: null });
    assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), result);
  } finally {
    unlinkSync(report);
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});
