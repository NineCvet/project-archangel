import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createBlankScene } from './prepare-blank-replay.mjs';
import { renderReplayEvidence } from './render-replay-evidence.mjs';

function sampleReport(t) {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-report-'));
  const photoPath = join(directory, 'scene.png');
  const reportPath = join(directory, 'replay.json');
  const bytes = createBlankScene();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const fixture = { path: 'scene.png', sha256, bytes: bytes.length };
  const files = [reportPath];
  const folders = [];
  function addFolder(name) {
    const path = mkdirSync(join(directory, name), { recursive: true });
    folders.push(path);
    return path;
  }
  function addImage(path, content) {
    const target = join(directory, path);
    writeFileSync(target, content);
    files.push(target);
    return { path, sha256: createHash('sha256').update(content).digest('hex'), bytes: content.length };
  }
  addImage('scene.png', bytes);
  writeFileSync(reportPath, JSON.stringify({
    mode: 'photo-replay', app: { variant: 'B0', packageId: 'com.multimodalapp.exp.b0', bundleVersion: '1.1.1' },
    results: [
      { name: 'Android target', status: 'passed', runtime: 'emulator' },
      { name: 'Replay same-scene', status: 'passed', output: 'Found <cup>',
        case: { id: 'same-scene', request: 'Find my cup', expectedPattern: 'cup', fixture, reference: fixture } },
      { name: 'Replay missing-scene', status: 'blocked', output: null, detail: 'No target',
        case: { id: 'missing-scene', fixture, source: { kind: 'video-frame',
          video: { name: 'test.mp4', sha256 }, requestedSeconds: 1, frameSeconds: 1.2 } } },
    ],
  }));
  t.after(() => {
    for (const path of files) unlinkSync(path);
    for (const path of folders.reverse()) rmdirSync(path);
    rmdirSync(directory);
  });
  return { directory, photoPath, reportPath, sha256, bytes, addImage, addFolder };
}

test('image evidence links cases to one embedded copy of their exact input', (t) => {
  const { reportPath, sha256 } = sampleReport(t);
  const html = renderReplayEvidence([reportPath]);
  assert.equal(html.match(/data:image\/png;base64,/g)?.length, 1);
  assert.match(html, new RegExp(`id="image-${sha256}"`));
  assert.match(html, /Found &lt;cup&gt;/);
  assert.match(html, /1 passed/);
  assert.match(html, /1 blocked/);
  assert.match(html, /Frame at 1.2 s, requested 1 s/);
  assert.match(html, /com\.multimodalapp\.exp\.b0/);
});

test('image evidence refuses to substitute a file whose bytes changed', (t) => {
  const { photoPath, reportPath } = sampleReport(t);
  writeFileSync(photoPath, 'Different bytes');
  assert.throws(() => renderReplayEvidence([reportPath]), /differ from the tested image/);
});

test('tracking evidence pairs verified frames and actual outcomes by source timestamp', (t) => {
  const { directory, reportPath, bytes, addImage } = sampleReport(t);
  const next = addImage('tracking-next.png', Buffer.concat([bytes, Buffer.from('next')]));
  const lost = addImage('tracking-lost.png', Buffer.concat([bytes, Buffer.from('lost')]));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const result = report.results[1];
  result.case.trackingFrames = [
    { atMs: 120, expectedStatus: 'tracked', fixture: next },
    { atMs: 260, expectedStatus: 'lost', fixture: lost },
    { atMs: 420, expectedStatus: 'tracked', fixture: next },
  ];
  const region = { x: 0.42, y: 0.25, width: 0.12, height: 0.3 };
  result.tracking = [
    { atMs: 260, status: 'lost', output: 'Tracking lost <search again>',
      backendDetails: { backend: 'photo-tracking', status: 'lost', atMs: 260, lastSeenRegion: region } },
    { atMs: 120, status: 'tracked', output: 'Following <target>', elapsedMs: 55, screenshot: { path: 'unused.png' },
      backendDetails: { backend: 'photo-tracking', status: 'tracked', atMs: 120,
        observation: { ...region, confidence: 0.97, seedSimilarity: 0.98, ambiguityMargin: 0.23, elapsedMs: 120 } } },
  ];
  writeFileSync(reportPath, JSON.stringify(report));
  const html = renderReplayEvidence([reportPath]);
  assert.equal(html.match(/data:image\/png;base64,/g)?.length, 3);
  assert.match(html, new RegExp(`href="#image-${next.sha256}"[^\\n]*tracking-next\\.png`));
  assert.match(html, new RegExp(`id="image-${lost.sha256}"`));
  assert.match(html, /120 ms since seed[\s\S]*Expected status<\/dt><dd>tracked[\s\S]*Following &lt;target&gt;/);
  assert.match(html, /260 ms since seed[\s\S]*Observed status<\/dt><dd>lost[\s\S]*Tracking lost &lt;search again&gt;/);
  assert.match(html, /420 ms since seed[\s\S]*Observed status<\/dt><dd>Unrecorded/);
  assert.match(html, /Confidence<\/dt><dd>0\.970/);
  assert.match(html, /Seed similarity<\/dt><dd>0\.980/);
  assert.match(html, /Ambiguity margin<\/dt><dd>0\.230/);
  assert.match(html, /Last seen region<\/dt><dd>x 0\.4200/);
  assert.doesNotMatch(html, /unused\.png/);
  writeFileSync(join(directory, lost.path), 'Different bytes');
  assert.throws(() => renderReplayEvidence([reportPath]), /tracking-lost\.png differ from the tested image/);
});

test('instrumentation evidence links verified fixtures and screenshots to exact model and app replies', (t) => {
  const { directory, reportPath, bytes, sha256, addImage, addFolder } = sampleReport(t);
  const fixtures = addFolder('fixtures');
  const scene = { ...addImage('fixtures/selected-frame.png', bytes), path: 'selected-frame.png' };
  const screenshot = addImage('01-near.png', Buffer.concat([bytes, Buffer.from('screen')]));
  const diagnosticScreenshot = addImage('02-setup.png', Buffer.concat([bytes, Buffer.from('diagnostic')]));
  writeFileSync(reportPath, JSON.stringify({
    mode: 'photo-replay', runtime: 'android-instrumentation',
    app: { variant: 'V3', packageId: 'com.multimodalapp.exp.v3.replay', apkSha256: sha256 },
    manifest: { name: 'suite.json', archive: 'replay-suite.zip', sha256, bytes: 5000 },
    device: { manufacturer: 'Example', model: 'QA <model>', sdk: 35, abis: ['arm64-v8a'], fingerprint: 'example/device' },
    plannedCases: 2,
    results: [
      { status: 'observed', output: 'First <reply>\nSecond line', analysisUiMs: 10204, elapsedMs: 13012,
        case: { id: 'near', request: 'Find my Stanley thermos', fixture: scene, targetPresent: true,
          frame: { kind: 'video-frame', frameSeconds: 4.2, requestedSeconds: 4.1, frameIndex: 126, pts: 378000,
            video: { name: 'clip.mp4', sha256 } } },
        backendDetails: { backend: 'local-vision-language', model: 'qwen35_08', question: 'a thermos or bottle',
          modelReply: 'Assistant:  <record>\nSecond line', structuredEvidence: { evidence: 'Stanley' }, inferenceMs: 9270 },
        screenshot },
      { status: 'failed', detail: 'Fixture unavailable', case: { id: 'setup' }, diagnosticScreenshot },
    ],
  }));
  const html = renderReplayEvidence([reportPath]);
  assert.equal(renderReplayEvidence([reportPath], { fixtures, screenshots: directory }), html);
  assert.match(html, /QA &lt;model&gt;/);
  assert.match(html, /Android instrumentation/);
  assert.match(html, /Recorded suite SHA-256/);
  assert.match(html, /Frame at 4\.2 s, requested 4\.1 s/);
  assert.match(html, /frame 126 · PTS 378000/);
  assert.match(html, /First &lt;reply&gt;\nSecond line/);
  assert.match(html, /Assistant:  &lt;record&gt;\nSecond line/);
  assert.match(html, /Structured visual evidence/);
  assert.match(html, /Backend analysis<\/dt><dd>9270 ms/);
  assert.match(html, /Analyze tap to observed UI<\/dt><dd>10204 ms/);
  assert.match(html, /No scene fixture recorded/);
  assert.match(html, /Verified diagnostic screenshot/);
  assert.match(html, new RegExp(`href="#screenshot-${screenshot.sha256}"`));
  assert.match(html, new RegExp(`id="screenshot-${screenshot.sha256}"`));
  assert.equal(html.match(/data:image\/png;base64,/g)?.length, 3);
  writeFileSync(join(directory, screenshot.path), 'Changed screenshot');
  assert.throws(() => renderReplayEvidence([reportPath]), /01-near\.png differ from the tested image/);
});

test('instrumentation setup failures render without images', (t) => {
  const { reportPath } = sampleReport(t);
  writeFileSync(reportPath, JSON.stringify({
    mode: 'photo-replay', runtime: 'android-instrumentation', setupError: 'Suite <unavailable>', results: [],
  }));
  const html = renderReplayEvidence([reportPath]);
  assert.match(html, /Setup error · Suite &lt;unavailable&gt;/);
  assert.doesNotMatch(html, /data:image/);
});
