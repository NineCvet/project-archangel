import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const extensions = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' };
const statusLabels = { passed: 'Passed', failed: 'Failed', blocked: 'Blocked', observed: 'Observed' };
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => entities[character]);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function verifyImage(fixture, directory, flat = false) {
  const { path, sha256, bytes } = fixture;
  const mime = typeof path === 'string' && extensions[extname(path).toLowerCase()];
  if (!mime || isAbsolute(path) || /^[a-z]:/i.test(path) || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(bytes) || bytes < 1 || (flat && !/^[a-z0-9][a-z0-9._-]*$/i.test(path))) {
    throw new Error('The replay report contains invalid image provenance.');
  }
  const file = resolve(directory, path);
  if (flat && dirname(realpathSync.native(file)) !== realpathSync.native(directory)) {
    throw new Error('Instrumentation evidence must resolve inside its image directory.');
  }
  const content = readFileSync(file);
  if (content.length !== bytes || digest(content) !== sha256) {
    throw new Error(`The bytes for ${path} differ from the tested image.`);
  }
  return { ...fixture, uri: `data:image/${mime};base64,${content.toString('base64')}` };
}

function showSource(source) {
  if (source?.kind === 'video-frame') {
    const { name, sha256 } = source.video;
    const lineage = [
      Number.isInteger(source.frameIndex) && `frame ${source.frameIndex}`,
      Number.isInteger(source.pts) && `PTS ${source.pts}`,
      source.timeBase && `time base ${source.timeBase}`,
    ].filter(Boolean).join(' · ');
    return `<p>Video ${escapeHtml(name)}. Frame at ${escapeHtml(source.frameSeconds)} s, requested ${escapeHtml(source.requestedSeconds)} s.</p>
      ${lineage ? `<p>${escapeHtml(lineage)}</p>` : ''}
      <p class="hash">Video SHA-256 ${escapeHtml(sha256)}</p>`;
  }
  if (source?.kind === 'bundled-synthetic-control') return `<p>${escapeHtml(source.description)}</p>`;
  if (source?.kind === 'public-sample' && /^https:\/\//i.test(source.url)) {
    return `<p><a href="${escapeHtml(source.url)}">Original public sample</a></p>`;
  }
  return source?.kind === 'synthetic' ? `<p>${escapeHtml(source.label)}</p>` : '';
}

const photoLink = (fixture, label) => `<a href="#image-${fixture.sha256}">${label} <code>${escapeHtml(fixture.path)}</code></a>`;
const screenshotLink = (fixture, label) => `<a href="#screenshot-${fixture.sha256}">${label} <code>${escapeHtml(fixture.path)}</code></a>`;
const number = (value, digits = 3) => Number.isFinite(value) ? value.toFixed(digits) : undefined;
const milliseconds = (value) => Number.isFinite(value) ? `${value} ms` : undefined;
const fields = (entries) => entries.filter(([, value]) => value != null)
  .map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join('');
const jsonDetails = (label, value) => value == null ? '' :
  `<details><summary>${label}</summary><pre>${escapeHtml(JSON.stringify(value, null, 2))}</pre></details>`;

function describeRegion(region) {
  const coordinates = ['x', 'y', 'width', 'height'].map((key) => number(region?.[key], 4));
  return coordinates.every((value) => value !== undefined)
    ? coordinates.map((value, index) => `${['x', 'y', 'width', 'height'][index]} ${value}`).join(' · ')
    : undefined;
}

function showTracking(result) {
  const plans = result.case.trackingFrames ?? [];
  const outcomes = result.tracking ?? [];
  const times = [...new Set([...plans, ...outcomes].map(({ atMs }) => atMs))].sort((a, b) => a - b);
  if (!times.length) return '';
  return `<section class="tracking"><h4>Tracking frames</h4><ol>${times.map((atMs) => {
    const plan = plans.find((item) => item.atMs === atMs);
    const step = outcomes.find((item) => item.atMs === atMs);
    const backend = step?.backendDetails;
    const observation = backend?.observation;
    const fields = [
      ['Expected status', plan?.expectedStatus ?? step?.expectedStatus ?? 'Unspecified'],
      ['Observed status', step?.status ?? 'Unrecorded'],
      ['App output', step?.output ?? 'No app response captured'],
      ['Run detail', step?.detail !== step?.output ? step?.detail : undefined],
      ['Backend', backend?.backend],
      ['Backend status', backend?.status],
      ['Backend timestamp', milliseconds(backend?.atMs)],
      ['Tracked region', describeRegion(observation)],
      ['Confidence', number(observation?.confidence)],
      ['Seed similarity', number(observation?.seedSimilarity)],
      ['Ambiguity margin', number(observation?.ambiguityMargin)],
      ['Tracking age', milliseconds(observation?.elapsedMs)],
      ['Last seen region', observation ? undefined : describeRegion(backend?.lastSeenRegion)],
      ['Backend error', backend?.error],
      ['Runner elapsed', milliseconds(step?.elapsedMs)],
      ['Evidence error', step?.evidenceError ?? (step?.screenshotError !== step?.detail ? step?.screenshotError : undefined)],
    ];
    return `<li><strong>${escapeHtml(atMs)} ms since seed</strong>
      ${plan?.fixture ? `<p>${photoLink(plan.fixture, 'Frame fixture')}</p>` : ''}
      <dl>${fields.filter(([, value]) => value != null).map(([label, value]) =>
        `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl></li>`;
  }).join('')}</ol></section>`;
}

function showInstrumentationCase(result) {
  const backend = result.backendDetails;
  const fieldsHtml = fields([
    ['Target annotation', typeof result.case.targetPresent === 'boolean' ? result.case.targetPresent ? 'Present' : 'Absent' : undefined],
    ['Backend', backend?.backend],
    ['Model', backend?.model],
    ['Visual question', backend?.question],
    ['Backend analysis', milliseconds(backend?.inferenceMs)],
    ['Analyze tap to observed UI', milliseconds(result.analysisUiMs)],
    ['Analysis wait before failure', milliseconds(result.analysisWaitMs)],
    ['Analysis timeout budget', milliseconds(result.analysisTimeoutMs)],
    ['Runner case elapsed', milliseconds(result.elapsedMs)],
    ['Screenshot error', result.screenshotError],
  ]);
  const photos = [
    result.screenshot && screenshotLink(result.screenshot, 'Verified result screenshot'),
    result.diagnosticScreenshot && screenshotLink(result.diagnosticScreenshot, 'Verified diagnostic screenshot'),
  ].filter(Boolean);
  return `${fieldsHtml ? `<dl>${fieldsHtml}</dl>` : ''}
    ${photos.length ? `<p>${photos.join('<br>')}</p>` : ''}
    ${backend?.modelReply != null ? `<h4>Exact recorded model reply</h4><pre>${escapeHtml(backend.modelReply)}</pre>` : ''}
    ${jsonDetails('Structured visual evidence', backend?.structuredEvidence)}
    ${jsonDetails('Recorded backend details', backend)}`;
}

function showCase(result, instrumentation) {
  const item = result.case;
  const status = statusLabels[result.status];
  if (!status) throw new Error(`Unknown result status for ${item.id}.`);
  return `<article class="case">
    <h3>${escapeHtml(item.id)} <span class="status ${result.status}">${status}</span></h3>
    <p>${[item.fixture ? photoLink(item.fixture, 'Scene') : 'No scene fixture recorded',
    ...[item.reference, ...(item.references ?? [])].filter(Boolean).map((reference) => photoLink(reference, 'Reference'))].join('<br>')}</p>
    ${showSource(item.source ?? item.frame)}
    <dl>
      <dt>Request</dt><dd>${escapeHtml(item.request ?? 'Describe scene')}</dd>
      <dt>Expected response</dt><dd>${item.expectedPattern ? `<code>${escapeHtml(item.expectedPattern)}</code>` : 'Saved for review'}</dd>
      <dt>App output</dt><dd class="reply">${escapeHtml(result.output ?? 'No app response captured')}</dd>
      ${result.detail && result.detail !== result.output ? `<dt>Run detail</dt><dd>${escapeHtml(result.detail)}</dd>` : ''}
    </dl>
    ${instrumentation ? showInstrumentationCase(result) : ''}
    ${showTracking(result)}
  </article>`;
}

function showInstrumentationRun(report) {
  const device = report.device;
  const startedAt = new Date(report.startedAtEpochMs);
  const fieldHtml = fields([
    ['Manufacturer', device?.manufacturer],
    ['Model', device?.model],
    ['Device identifier', device?.device],
    ['Android SDK', device?.sdk],
    ['Android build fingerprint', device?.fingerprint],
    ['Supported ABIs', device?.abis?.join(', ')],
    ['Display', device?.display],
    ['Display density', device?.densityDpi],
    ['Available processors', device?.availableProcessors],
    ['Started at', Number.isFinite(startedAt.getTime()) ? startedAt.toISOString() : undefined],
    ['Planned cases', report.plannedCases],
    ['Run elapsed', milliseconds(report.elapsedMs)],
  ]);
  const archive = report.manifest;
  return `${fieldHtml ? `<dl>${fieldHtml}</dl>` : ''}
    ${archive?.sha256 ? `<p class="hash">Recorded suite SHA-256 ${escapeHtml(archive.sha256)}
      ${archive.archive ? ` · ${escapeHtml(archive.archive)}` : ''}${archive.bytes ? ` · ${escapeHtml(archive.bytes)} bytes` : ''}</p>` : ''}
    ${report.setupError ? `<p class="status failed">Setup error · ${escapeHtml(report.setupError)}</p>` : ''}
    ${report.models?.length ? jsonDetails('Recorded model files', report.models) : ''}`;
}

function figures(images, kind, label) {
  return [...images.values()].map((image) => `<figure id="${kind}-${image.sha256}">
    <img src="${image.uri}" alt="${label} ${escapeHtml(image.path)}" loading="lazy">
    <figcaption><strong>${escapeHtml(basename(image.path))}</strong> <span>${image.bytes.toLocaleString('en-US')} bytes</span>
    <div class="hash">SHA-256 ${image.sha256}</div></figcaption>
  </figure>`).join('\n');
}

export function renderReplayEvidence(reports, { fixtures, screenshots } = {}) {
  if ((fixtures || screenshots) && reports.length !== 1) throw new Error('Image directory overrides require one replay report.');
  const images = new Map();
  const captures = new Map();
  const runs = [];
  const totals = { passed: 0, failed: 0, blocked: 0, observed: 0 };
  for (const file of reports) {
    const report = JSON.parse(readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
    if (report.mode !== 'photo-replay') throw new Error(`${basename(file)} is not a photo replay report.`);
    const instrumentation = report.runtime === 'android-instrumentation';
    const fixtureDirectory = fixtures ?? (instrumentation ? resolve(dirname(file), 'fixtures') : dirname(file));
    const screenshotDirectory = screenshots ?? dirname(file);
    const cases = report.results.filter((result) => result.case);
    const app = report.app ?? {};
    const target = report.results.find((result) => result.name === 'Android target');
    if (!cases.length && !instrumentation) throw new Error(`${basename(file)} has no image cases.`);
    for (const result of cases) {
      if (!Object.hasOwn(totals, result.status)) throw new Error(`Unknown result status for ${result.case.id}.`);
      const { fixture, reference, references = [], trackingFrames = [] } = result.case;
      for (const item of [fixture, reference, ...references, ...trackingFrames.map((frame) => frame.fixture)].filter(Boolean)) {
        const image = verifyImage(item, fixtureDirectory, instrumentation);
        if (!images.has(item.sha256)) images.set(item.sha256, image);
      }
      if (instrumentation) {
        for (const screenshot of [result.screenshot, result.diagnosticScreenshot].filter(Boolean)) {
          const image = verifyImage(screenshot, screenshotDirectory, true);
          if (!captures.has(screenshot.sha256)) captures.set(screenshot.sha256, image);
        }
      }
      totals[result.status] += 1;
    }
    const identity = [app.packageId, app.versionName && `native ${app.versionName}`, app.bundleVersion && `bundle ${app.bundleVersion}`,
      instrumentation ? 'Android instrumentation' : target?.runtime]
      .filter(Boolean).join(' · ');
    runs.push(`<section class="run">
      <h2>${escapeHtml(app.variant ?? 'Archangel replay')} <small>${escapeHtml(report.manifest?.name ?? basename(file))}</small></h2>
      <p>${escapeHtml(identity || 'App identity unavailable')}</p>
      ${app.apkSha256 ? `<p class="hash">APK SHA-256 ${escapeHtml(app.apkSha256)}</p>` : ''}
      ${report.note ? `<p>${escapeHtml(report.note)}</p>` : ''}
      ${instrumentation ? showInstrumentationRun(report) : ''}
      <div class="cases">${cases.map((result) => showCase(result, instrumentation)).join('\n')}</div>
    </section>`);
  }
  if (!runs.length) throw new Error('Supply at least one photo replay report.');
  const counts = Object.entries(totals).filter(([, value]) => value).map(([status, count]) =>
    `<span class="status ${status}">${count} ${statusLabels[status].toLowerCase()}</span>`).join(' ');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Archangel photo replay evidence</title>
<style>
*{box-sizing:border-box}body{max-width:76rem;margin:auto;padding:2rem clamp(1rem,4vw,3rem);font:1rem/1.5 system-ui,sans-serif;background:#f5f7fa;color:#17233a}
h1,h2,h3{line-height:1.2;margin-top:0}h1{font-size:clamp(2rem,5vw,3rem)}h2{margin-top:2rem}h3{display:flex;gap:.6rem;align-items:center;flex-wrap:wrap}
a{color:#144f7c}small{font-size:.85rem;font-weight:500;color:#475871}.counts{display:flex;gap:.55rem;flex-wrap:wrap}
.gallery,.cases{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:1rem}.gallery{grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))}figure,.case{margin:0;background:white;border:1px solid #d4dce6;border-radius:.7rem;overflow:hidden}
figure img{display:block;width:100%;height:15rem;object-fit:contain;background:#e9edf2}figcaption,.case{padding:1rem}figcaption span{margin-left:.35rem;color:#475871}
.hash,code{overflow-wrap:anywhere;font-family:ui-monospace,monospace;font-size:.85rem}.hash{color:#45546a;margin-top:.3rem}
.status{border-radius:.3rem;padding:.2rem .5rem;font-size:.85rem;font-weight:650}.passed{background:#dcefe4;color:#18492f}.failed{background:#f8e0e0;color:#812b31}.blocked,.observed{background:#ece9df;color:#594618}
dt{font-weight:650;margin-top:.65rem}dd{margin:.15rem 0}.run{margin-bottom:2rem}
pre,.reply{white-space:pre-wrap;overflow-wrap:anywhere}pre{padding:.65rem;background:#edf2f8;border-radius:.35rem}
details{margin:.5rem 0}summary{cursor:pointer}
.tracking h4{margin:1.4rem 0 .5rem}.tracking ol{padding-left:1.35rem}.tracking li{border-top:1px solid #d4dce6;padding:.65rem .35rem}.tracking li p{margin:.3rem 0}
</style></head><body><main><header><h1>Archangel photo replay evidence</h1>
<p>${images.size} unique images. SHA-256 checks confirmed the embedded image bytes match the inputs recorded by the runner.
${captures.size ? ` ${captures.size} verified screenshots.` : ''}</p>
<div class="counts">${counts}</div></header>
<section><h2>Replay images</h2><div class="gallery">${figures(images, 'image', 'Test fixture')}</div></section>
${runs.join('\n')}
${captures.size ? `<section><h2>Android screenshots</h2><div class="gallery">${figures(captures, 'screenshot', 'Android screenshot')}</div></section>` : ''}
</main></body></html>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      output: { type: 'string' }, fixtures: { type: 'string' }, screenshots: { type: 'string' },
    } });
    if (!values.output || !positionals.length) {
      throw new Error('Usage: node scripts/render-replay-evidence.mjs --output report.html [--fixtures DIRECTORY] [--screenshots DIRECTORY] replay.json [replay.json ...]');
    }
    writeFileSync(values.output, renderReplayEvidence(positionals, values), { flag: 'wx' });
    console.log(`Wrote ${values.output}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
