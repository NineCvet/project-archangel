import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { askTypedConversation, readConversationCases, runConversations } from './android-conversation.mjs';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const B0 = 'com.multimodalapp.exp.b0';
const L1 = 'com.multimodalapp.exp.l1';
const packagePattern = /^com\.multimodalapp(?:\.exp\.[a-z][a-z0-9]*)?(?:\.(?:debug|replay))?$/;
const smokeChecks = ['Launch Archangel', 'Save a room', 'Save an item', 'Room and item persist after restart',
  'Camera permission denial and return to text input', 'Microphone denial and typed response',
  'Test Lab saves a conversation trial', 'Open JSONL and CSV share sheets'];
const help = `Usage: node scripts/android-smoke.mjs [--probe | --dedicated] [--serial SERIAL]
  [--adb PATH] [--package ID] [--apk PATH] [--metro URL]
  [--replay PATH | --conversation PATH | --conversation-smoke]
  [--report PATH] [--screenshots DIRECTORY] [--json]

--probe      Discover the Android target without interacting with its apps (default).
--dedicated  Run on a disposable test app. The smoke flow saves test records, restarts
             the app, and changes its permission state. It never clears app data.
--apk        Install this APK only if the target package is absent. No upgrade is done.
--metro      Launch a development APK through Metro. Loopback URLs use adb reverse.
--replay     Run the supplied JSON array of photo cases in a development build.
             Each case has id, file, request, optional mode (item or scene), optional
             reference or references, optional referenceMarkRegion for the first reference,
             optional oracleRegion and oracleIdentity for replay diagnostics, optional trackingFrames,
             optional expectedPattern checked against the visible result,
             and optional source (video-frame, public-sample, or synthetic).
--conversation  Run the supplied JSON array of typed turns (id, request, expectedPattern).
--conversation-smoke  Run the B0 microphone, typed fallback, and Test Lab export checks.
--report     Save the JSON report after each check, including any results before interruption.
--screenshots  Capture each completed replay result as an Android PNG.
Exit codes   0 passed, 1 failed, 2 blocked.`;

class Blocked extends Error {}

export function parseDevices(output) {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(\S+)\s+(device|unauthorized|offline|recovery|sideload|no permissions)(?:\s|$)/);
    return match ? [{ serial: match[1], state: match[2] }] : [];
  });
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, key) =>
    key.startsWith('#x') ? String.fromCodePoint(Number.parseInt(key.slice(2), 16)) :
      key.startsWith('#') ? String.fromCodePoint(Number(key.slice(1))) : entities[key]);
}

export function parseHierarchy(xml) {
  const stack = [];
  const nodes = [];
  for (const [tag, source] of xml.matchAll(/<node\b([^>]*)>|<\/node>/g)) {
    if (!source) { stack.pop(); continue; }
    const attrs = Object.fromEntries(Array.from(source.matchAll(/([\w-]+)="([^"]*)"/g),
      ([, key, value]) => [key, decodeXml(value)]));
    const bounds = (attrs.bounds?.match(/-?\d+/g) ?? []).map(Number);
    const node = { attrs, bounds, parent: stack.at(-1), children: [] };
    node.parent?.children.push(node);
    nodes.push(node);
    if (!tag.endsWith('/>')) stack.push(node);
  }
  return nodes;
}

function isVisible({ attrs, bounds: [left, top, right, bottom] }) {
  return attrs['visible-to-user'] !== 'false' && right > left && bottom > top;
}

function hasLabel(node, label) {
  return [node.attrs['content-desc'], node.attrs.text].some((value) =>
    value && (label instanceof RegExp ? label.test(value) : value === label));
}

function hasId(node, id) {
  const resource = node.attrs['resource-id'];
  return resource === id || resource?.endsWith(`:id/${id}`);
}

function targets(nodes, label) {
  return nodes.filter((node) => isVisible(node) && hasLabel(node, label));
}

function clickable(nodes, label) {
  return targets(nodes, label).find((node) => node.attrs.clickable === 'true' && node.attrs.enabled !== 'false');
}

export function findTab(nodes, name) {
  // Android may include the tab icon glyph before the name in the content description.
  const label = new RegExp(`^(?:[^\\p{L}\\p{N}]+, )?${name}(?:,? tab)?(?:,? \\d+ of \\d+)?$`, 'iu');
  return targets(nodes, label).filter((node) => node.attrs.clickable === 'true')
    .sort((a, b) => b.bounds[1] - a.bounds[1])[0];
}

export function findChoice(nodes, field, answer) {
  const prompt = targets(nodes, field)[0];
  if (!prompt) return undefined;
  const choices = targets(nodes, answer).filter((choice) => choice.attrs.clickable === 'true' &&
    choice.bounds[1] >= prompt.bounds[3] && choice.bounds[1] - prompt.bounds[3] < 100)
    .sort((a, b) => a.bounds[1] - b.bounds[1]);
  return choices.find((choice) => choice.parent === prompt.parent || choice.parent?.parent === prompt.parent) ?? choices[0];
}

const quote = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;
const commandError = ({ error, stderr, stdout }) => (error?.message || stderr?.trim() || stdout?.trim() ||
  'the command exited without a diagnostic').replace(/\s+/g, ' ').slice(0, 500);

export function createAndroid(adb, serial, packageId, metro, env) {
  const invoke = (args, options = {}) => spawnSync(adb, serial ? ['-s', serial, ...args] : args,
    { encoding: 'utf8', timeout: 40_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env, ...options });
  const run = (args, options) => {
    const result = invoke(args, options);
    if (result.status !== 0) {
      const detail = commandError(result);
      if (result.error?.code === 'ETIMEDOUT' || /device\b.*\b(?:not found|offline|unauthorized)|cannot connect to daemon/i.test(detail)) {
        throw new Blocked(detail);
      }
      throw new Error(detail);
    }
    return result.stdout.trim();
  };
  const shell = (command, options) => run(['shell', '-T', command], options);
  const windowFile = `/data/local/tmp/archangel-smoke-${process.pid}.xml`;
  async function tree() {
    // `uiautomator dump` can briefly fail while a screen is animating or drawing a camera preview.
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        shell(`uiautomator dump ${windowFile}`);
        return parseHierarchy(shell(`cat ${windowFile}`));
      } catch (error) {
        if (error instanceof Blocked) throw error;
        lastError = error;
        await delay(350);
      }
    }
    throw lastError;
  }

  function scroll(nodes, direction) {
    const area = ({ bounds: [left, top, right, bottom] }) => (right - left) * (bottom - top);
    const visible = nodes.filter(isVisible);
    const frame = visible.filter((node) => node.attrs.scrollable === 'true').sort((a, b) => area(b) - area(a))[0]
      ?? visible[0];
    if (!frame) return;
    const [left, top, right, bottom] = frame.bounds;
    const x = Math.round((left + right) / 2);
    const upper = Math.round(top + (bottom - top) * 0.25);
    const lower = Math.round(top + (bottom - top) * 0.78);
    shell(`input swipe ${x} ${direction === 'down' ? `${lower} ${x} ${upper}` : `${upper} ${x} ${lower}`} 320`);
  }

  async function locate(select, description, { direction, timeout = 24_000, pollMs = 300 } = {}) {
    const until = Date.now() + timeout;
    do {
      const nodes = await tree();
      const found = select(nodes);
      if (found) return found;
      if (direction) scroll(nodes, direction);
      await delay(pollMs);
    } while (Date.now() < until);
    throw new Error(`The Android UI did not expose ${description}.`);
  }

  function tapNode({ bounds: [left, top, right, bottom] }) {
    shell(`input tap ${Math.round((left + right) / 2)} ${Math.round((top + bottom) / 2)}`);
  }

  const tap = async (label, options) => tapNode(await locate((nodes) => {
    const enabled = clickable(nodes, label);
    if (enabled || targets(nodes, label).some((node) => node.attrs.clickable === 'true')) return enabled;
    return targets(nodes, label)[0];
  }, `“${label}”`, options));
  const see = (label, options) => locate((nodes) => targets(nodes, label)[0], `“${label}”`, options);
  const byId = (id, options) => locate((nodes) => nodes.find((node) => isVisible(node) && hasId(node, id)),
    `the ${id} view`, options);
  const back = () => shell('input keyevent KEYCODE_BACK');
  async function tab(name) {
    tapNode(await locate((nodes) => findTab(nodes, name), `the ${name} tab`));
  }

  async function enter(label, value, options) {
    const node = await locate((nodes) => targets(nodes, label).find((entry) => entry.attrs.class === 'android.widget.EditText'),
      `editable “${label}”`, options);
    tapNode(node);
    if (node.attrs.text) {
      shell(`input keyevent KEYCODE_MOVE_END ${Array.from(node.attrs.text, () => 'KEYCODE_DEL').join(' ')}`);
    }
    shell(`input text ${quote(value.replaceAll(' ', '%s'))}`);
    const inputMethod = invoke(['shell', '-T',
      "dumpsys -t 2 input_method | grep -m 1 -E 'mInputShown=true|mIsInputViewShown=true'"]).stdout;
    if (inputMethod?.trim()) back();
  }

  async function launch() {
    shell(`am force-stop ${packageId}`);
    const since = shell("date '+%m-%d %H:%M:%S.000'");
    const devClient = metro ? `-a android.intent.action.VIEW --ez EXDevMenuDisableAutoLaunch true -d ${
      quote(`exp+multimodal-app://expo-development-client/?url=${encodeURIComponent(metro)}`)}` : '';
    const started = shell(`am start -W ${devClient} -n ${packageId}/com.multimodalapp.MainActivity`);
    if (/\bError:|\bException/.test(started)) throw new Error(started);
    try {
      await locate((nodes) => {
        if (targets(nodes, /^Archangel.*(?:keeps stopping|has stopped)$/i).length) {
          throw new Error('Android opened an Archangel crash dialog.');
        }
        if (metro && targets(nodes, 'There was a problem loading the project.').length) {
          const diagnostic = nodes.find((node) => /^(?:failed to connect|unable to load)/i.test(node.attrs.text));
          throw new Error(diagnostic?.attrs.text ?? 'The Android development client could not load Metro.');
        }
        return targets(nodes, 'Talk to Archangel')[0];
      }, 'the Archangel home screen', { direction: 'up', timeout: metro ? 90_000 : 30_000 });
    } catch (error) {
      const logs = invoke(['shell', '-T', `logcat -d -T ${quote(since)} -s AndroidRuntime:E`]).stdout ?? '';
      const lines = logs.split(/\r?\n/);
      const crash = lines.findIndex((line) => line.includes(`Process: ${packageId}, PID:`));
      if (crash >= 0) {
        const detail = lines[crash + 1]?.replace(/^.*?AndroidRuntime:\s*/, '');
        throw new Error(`Archangel crashed during startup${detail ? `: ${detail}` : '.'}`);
      }
      throw error;
    }
  }

  async function denyPermission() {
    tapNode(await locate((nodes) => nodes.find((node) => isVisible(node) && hasId(node, 'permission_deny_button')) ??
      clickable(nodes, /^(?:Don.t allow|Deny)$/i), 'the Android permission denial button'));
  }

  async function resetPermission(permission) {
    shell(`pm revoke ${packageId} android.permission.${permission}`);
    // Repeated smoke runs need a denied permission that Android still allows the app to request.
    shell(`pm clear-permission-flags ${packageId} android.permission.${permission} user-fixed`);
    shell(`pm set-permission-flags ${packageId} android.permission.${permission} user-set`);
  }

  return { back, byId, denyPermission, enter, invoke, launch, locate, resetPermission, run, see, shell, tab, tap, tapNode,
    cleanup: () => invoke(['shell', '-T', `rm -f ${windowFile}`]) };
}

function aaptFor(adb) {
  const executable = process.platform === 'win32' ? 'aapt.exe' : 'aapt';
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    dirname(dirname(resolve(adb))), join(appRoot, '.android-sdk')].filter(Boolean);
  for (const sdk of sdks) {
    const buildTools = join(sdk, 'build-tools');
    if (!existsSync(buildTools)) continue;
    for (const version of readdirSync(buildTools).sort().reverse()) {
      const path = join(buildTools, version, executable);
      if (existsSync(path)) return path;
    }
  }
  return executable;
}

function installIfAbsent(android, adb, packageId, apk, abis) {
  if (android.invoke(['shell', '-T', `pm path ${packageId}`]).stdout?.includes('package:')) return;
  if (!apk) throw new Blocked(`${packageId} is absent. Install a dedicated APK or provide --apk.`);
  const badging = spawnSync(aaptFor(adb), ['dump', 'badging', resolve(apk)],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (badging.status !== 0) throw new Blocked(`Could not inspect the APK with aapt: ${commandError(badging)}`);
  const apkPackage = badging.stdout.match(/^package: name='([^']+)'/m)?.[1];
  if (apkPackage !== packageId) throw new Blocked(`The APK package is ${apkPackage ?? 'unknown'}, expected ${packageId}.`);
  const native = badging.stdout.match(/^native-code: (.*)$/m)?.[1] ?? '';
  const nativeAbis = Array.from(native.matchAll(/'([^']+)'/g), ([, abi]) => abi);
  if (nativeAbis.length && !nativeAbis.some((abi) => abis.includes(abi))) {
    throw new Blocked(`The APK needs ${nativeAbis.join(', ')}. The Android target supports ${abis.join(', ')}.`);
  }
  const installed = android.run(['install', resolve(apk)]);
  if (!/^Success\b/m.test(installed)) throw new Error(`APK installation did not report success: ${installed}`);
}

function ensureMetroTunnel(android, metro) {
  if (!metro || !['127.0.0.1', 'localhost'].includes(metro.hostname)) return;
  const port = `tcp:${metro.port || (metro.protocol === 'https:' ? '443' : '80')}`;
  const mapping = android.run(['reverse', '--list']).split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).slice(-2)).find(([remote]) => remote === port);
  if (mapping && mapping[1] !== port) throw new Blocked(`The emulator already maps ${port} to ${mapping[1]}.`);
  if (!mapping) android.run(['reverse', '--no-rebind', port, port]);
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digestPattern = /^[0-9a-f]{64}$/i;
const testLabBuild = /^Build ([A-Z][A-Z0-9]*) · app (\S+)$/;

export function readInstalledApp(android, packageId, includeApkDigest) {
  const shell = (command, options) => {
    const result = android.invoke(['shell', '-T', command], options);
    return result.status === 0 ? result.stdout ?? '' : '';
  };
  const packageDump = shell(`dumpsys package ${quote(packageId)}`);
  const versionName = packageDump.match(/^\s*versionName=(\S+)\s*$/m)?.[1];
  const versionCode = packageDump.match(/^\s*versionCode=(\d+)\b/m)?.[1];
  const app = { packageId, ...(versionName ? { versionName } : {}), ...(versionCode ? { versionCode: Number(versionCode) } : {}) };
  if (includeApkDigest) {
    const baseApk = shell(`pm path ${quote(packageId)}`).match(/^package:(\/data\/app\/(?:[\w.+=~-]+\/)+base\.apk)\r?$/m)?.[1];
    if (baseApk && !baseApk.split('/').some((part) => part === '.' || part === '..')) {
      const digest = shell(`sha256sum ${quote(baseApk)}`, { timeout: 15_000 }).trim().split(/\s+/, 1)[0];
      if (digestPattern.test(digest)) app.apkSha256 = digest.toLowerCase();
    }
  }
  return app;
}

function readReplayRegion(value, id, description) {
  if (value === undefined) return undefined;
  const { x, y, width, height } = value ?? {};
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      width <= 0 || height <= 0 || x + width > 1 || y + height > 1) {
    throw new Error(`Replay case ${id} needs a normalized region inside ${description}.`);
  }
  return { x, y, width, height };
}

function readReplaySource(source, id) {
  if (source === undefined) return undefined;
  const { kind, video, requestedSeconds, frameSeconds, url, label } = source ?? {};
  if (kind === 'public-sample') {
    let parsed;
    try { if (typeof url === 'string' && url.length <= 2048) parsed = new URL(url); }
    catch { /* Use the case ID to report an invalid link. */ }
    if (parsed?.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new Error(`Replay case ${id} needs a public HTTPS source URL.`);
    }
    return { kind, url: parsed.href };
  }
  if (kind === 'synthetic') {
    if (typeof label !== 'string' || !label.trim() || label.length > 160 || /[\r\n]/.test(label)) {
      throw new Error(`Replay case ${id} needs a short synthetic source label.`);
    }
    return { kind, label };
  }
  if (kind !== 'video-frame') throw new Error(`Replay case ${id} has an unsupported source kind.`);
  const { name, bytes, sha256: digest } = video ?? {};
  if (typeof name !== 'string' || !name.trim() || /[/\\:\r\n]/.test(name) ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || typeof digest !== 'string' || !digestPattern.test(digest) ||
      !Number.isFinite(requestedSeconds) || requestedSeconds < 0 || !Number.isFinite(frameSeconds) || frameSeconds < 0) {
    throw new Error(`Replay case ${id} has invalid video frame provenance.`);
  }
  return { kind, video: { name, bytes, sha256: digest.toLowerCase() }, requestedSeconds, frameSeconds };
}

export function readReplayCases(path) {
  const manifest = JSON.parse(readFileSync(path, 'utf8').replace(/^\ufeff/, ''));
  if (!Array.isArray(manifest) || !manifest.length) throw new Error('Replay manifest must contain one or more cases.');
  const ids = new Set();
  return manifest.map((entry) => {
    const { id, mode = 'item', request, file, reference, references, oracleRegion, oracleIdentity,
      referenceMarkRegion, trackingFrames, lastSightingQuestion, expectedPattern, source } = entry ?? {};
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw new Error('Replay cases need unique nonempty IDs.');
    ids.add(id);
    if (!['item', 'scene'].includes(mode) || (request !== undefined && typeof request !== 'string') ||
      (mode === 'item' && !request?.trim())) {
      throw new Error(`Replay case ${id} needs a valid mode and a nonempty item request.`);
    }
    if (typeof file !== 'string' || (reference !== undefined && (typeof reference !== 'string' || !reference))) {
      throw new Error(`Replay case ${id} needs a photo path.`);
    }
    if (references !== undefined && (reference !== undefined || !Array.isArray(references) || references.length < 1 ||
      references.length > 3 || references.some((path) => typeof path !== 'string' || !path) ||
      new Set(references).size !== references.length)) {
      throw new Error(`Replay case ${id} needs one to three distinct reference paths.`);
    }
    const region = readReplayRegion(oracleRegion, id, 'the scene');
    if (region && mode !== 'item') throw new Error(`Replay case ${id} needs an item search with a region inside the scene.`);
    const referenceRegion = readReplayRegion(referenceMarkRegion, id, 'the first reference photo');
    if (referenceRegion && (mode !== 'item' || (!reference && !references?.length))) {
      throw new Error(`Replay case ${id} needs an item search and a saved reference for referenceMarkRegion.`);
    }
    if (oracleIdentity !== undefined && (!region || !['target', 'lookalike'].includes(oracleIdentity))) {
      throw new Error(`Replay case ${id} needs a labeled region with target or lookalike identity.`);
    }
    if (expectedPattern !== undefined && (typeof expectedPattern !== 'string' || !expectedPattern.trim())) {
      throw new Error(`Replay case ${id} has an invalid expectedPattern.`);
    }
    const loadPhoto = (source, stem) => {
      const extension = basename(source).match(/\.(jpe?g|png|webp)$/i)?.[1].toLowerCase();
      if (!extension) throw new Error(`Replay case ${id} has an unsupported photo extension.`);
      const manifestDirectory = dirname(resolve(path));
      const photoPath = resolve(manifestDirectory, source);
      const relativePath = relative(manifestDirectory, photoPath);
      const reportPath = (isAbsolute(relativePath) ? basename(photoPath) : relativePath).split(sep).join('/');
      let bytes;
      try {
        if (statSync(photoPath, { throwIfNoEntry: false })?.isFile()) bytes = readFileSync(photoPath);
      } catch { /* Report the fixture path without its private host prefix. */ }
      if (!bytes) throw new Error(`Replay case ${id} cannot read ${reportPath}.`);
      const digest = sha256(bytes);
      return { path: photoPath, name: `${stem}-${digest}.${extension}`,
        provenance: { path: reportPath, bytes: bytes.length, sha256: digest } };
    };
    const scene = loadPhoto(file, 'scene');
    const referencePhoto = reference && loadPhoto(reference, 'reference');
    const referencePhotos = references?.map((path, index) => loadPhoto(path, `reference-${index + 1}`));
    let frames;
    if (trackingFrames !== undefined) {
      if (mode !== 'item' || !Array.isArray(trackingFrames) || trackingFrames.length < 1 || trackingFrames.length > 4) {
        throw new Error(`Replay case ${id} needs one to four tracking frames in an item search.`);
      }
      let previousAt = 0;
      frames = trackingFrames.map((frame, index) => {
        const { file, atMs, expectedStatus } = frame ?? {};
        if (typeof file !== 'string' || !file || !Number.isSafeInteger(atMs) || atMs <= previousAt || !['tracked', 'lost'].includes(expectedStatus)) {
          throw new Error(`Replay case ${id} tracking frames need a photo path, increasing positive atMs, and tracked or lost expectedStatus.`);
        }
        previousAt = atMs;
        return { photo: loadPhoto(file, `track-${index + 1}`), atMs, expectedStatus };
      });
    }
    let question;
    if (lastSightingQuestion !== undefined) {
      const { request, expectedPattern } = lastSightingQuestion ?? {};
      if (!frames?.some(({ expectedStatus }) => expectedStatus === 'lost') || typeof request !== 'string' || !request.trim() ||
          typeof expectedPattern !== 'string' || !expectedPattern.trim()) {
        throw new Error(`Replay case ${id} needs a lastSightingQuestion request and expectedPattern after an expected tracking loss.`);
      }
      question = { request, expectedPattern, expectedBackend: 'offline' };
    }
    const sourceDetails = readReplaySource(source, id);
    const provenance = { id, mode, request: request ?? null, expectedPattern: expectedPattern ?? null,
      fixture: scene.provenance, ...(referencePhoto ? { reference: referencePhoto.provenance } : {}),
      ...(referencePhotos ? { references: referencePhotos.map((photo) => photo.provenance) } : {}),
      ...(referenceRegion ? { referenceMarkRegion: referenceRegion } : {}),
      ...(frames ? { trackingFrames: frames.map(({ photo, atMs, expectedStatus }) => ({ fixture: photo.provenance, atMs, expectedStatus })) } : {}),
      ...(question ? { lastSightingQuestion: question } : {}),
      ...(region ? { oracleRegion: region } : {}),
      ...(oracleIdentity ? { oracleIdentity } : {}),
      ...(sourceDetails ? { source: sourceDetails } : {}) };
    return { id, mode, request, scene, reference: referencePhoto, references: referencePhotos, oracleRegion: region,
      referenceMarkRegion: referenceRegion, trackingFrames: frames,
      lastSightingQuestion: question && { ...question, expected: new RegExp(question.expectedPattern, 'i') },
      expected: expectedPattern && new RegExp(expectedPattern, 'i'), provenance };
  });
}

export async function replayPhotos(android, app, cases, check, screenshots) {
  const privateDir = 'cache/archangel-replay';
  const inAppCommand = (command) => `run-as ${app.packageId} sh -c ${quote(command)}`;
  const inApp = (command) => android.shell(inAppCommand(command));
  try { inApp(`mkdir -p ${privateDir}`); }
  catch { throw new Blocked('Photo replay needs an installed debuggable Archangel build.'); }
  function stageFile(path, name) {
    // Windows adb shell forwarding can truncate binary stdin. adb push transfers the whole file.
    const remote = `/data/local/tmp/archangel-replay-${randomUUID()}-${name}`;
    try {
      android.run(['push', path, remote]);
      android.shell(`chmod 644 ${remote}`);
      inApp(`cp ${remote} ${privateDir}/${name}`);
    } catch (error) {
      error.message = error.message.replaceAll(path, name).replaceAll(remote, name);
      throw error;
    } finally {
      android.invoke(['shell', '-T', `rm -f ${remote}`]);
    }
  }
  function stagePhoto(photo, directory) {
    let bytes;
    try { bytes = readFileSync(photo.path); }
    catch { throw new Error(`Could not read fixture ${photo.provenance.path} for staging.`); }
    if (bytes.length !== photo.provenance.bytes || sha256(bytes) !== photo.provenance.sha256) {
      throw new Error(`Fixture ${photo.provenance.path} changed after loading the replay manifest.`);
    }
    const staged = join(directory, photo.name);
    writeFileSync(staged, bytes);
    stageFile(staged, photo.name);
  }
  const replayError = (output) => ({ output, detail: output,
    status: /download|not installed|not available|choose an offline build|save a photo/i.test(output) ? 'blocked' : 'failed' });

  function capture(index, id) {
    if (!screenshots) return {};
    const image = android.invoke(['exec-out', 'screencap', '-p'], { encoding: null });
    const png = image.stdout;
    const signature = Buffer.from('89504e470d0a1a0a', 'hex');
    if (image.status !== 0 || !png?.subarray(0, 8).equals(signature)) {
      return { screenshotError: 'Android did not return a valid PNG screenshot.' };
    }
    const path = `${String(index + 1).padStart(2, '0')}-${id.replace(/[^a-z0-9_-]/gi, '_').slice(0, 72)}.png`;
    try {
      writeFileSync(join(screenshots, path), png, { flag: 'wx' });
      return { screenshot: { path, bytes: png.length, sha256: sha256(png) } };
    } catch (error) {
      return { screenshotError: `Could not save the screenshot (${error.code ?? 'write error'}).` };
    }
  }

  function readBackendEvidence() {
    try { return { backendDetails: JSON.parse(inApp(`cat ${privateDir}/result.json 2>/dev/null`)) }; }
    catch { return {}; }
  }

  async function trackReplay(frames, index, id) {
    const tracking = [];
    let stopReason;
    try {
      await android.tap('Yes, found it', { direction: 'down' });
      await android.tap('Start tracking', { direction: 'down' });
    } catch (error) {
      stopReason = `Tracking setup failed. ${error.message}`;
    }
    for (const [position, { atMs, expectedStatus }] of frames.entries()) {
      const frame = { atMs, expectedStatus };
      if (stopReason) {
        tracking.push({ ...frame, status: position === 0 ? 'failed' : 'skipped', detail: stopReason });
        continue;
      }
      const started = performance.now();
      try {
        inApp(`rm -f ${privateDir}/result.json`);
        await android.tap('Analyze next frame', { direction: 'down' });
        const result = await android.locate((nodes) => nodes.find((node) => isVisible(node) &&
          ['archangel-replay-track-tracked', 'archangel-replay-track-lost', 'archangel-replay-preview-error']
            .some((resourceId) => hasId(node, resourceId)) && (node.attrs.text || node.attrs['content-desc'])),
        'the tracking frame result', { direction: 'up', timeout: 45_000 });
        const output = result.attrs.text || result.attrs['content-desc'];
        const evidence = { ...readBackendEvidence(), elapsedMs: Math.round(performance.now() - started) };
        if (hasId(result, 'archangel-replay-preview-error')) {
          stopReason = 'Android could not display the staged tracking preview.';
          tracking.push({ ...frame, status: 'failed', output, detail: stopReason, screenshotError: stopReason, ...evidence });
          continue;
        }
        const status = hasId(result, 'archangel-replay-track-tracked') ? 'tracked' : 'lost';
        const telemetry = evidence.backendDetails ? {} : { evidenceError: 'Android did not record backend evidence for this tracking frame.' };
        tracking.push({ ...frame, status, output, ...evidence, ...telemetry, ...capture(index, `${id.slice(0, 58)}-track-${position + 1}`) });
        if (status === 'lost') stopReason = 'The earlier frame ended tracking.';
      } catch (error) {
        stopReason = error.message;
        tracking.push({ ...frame, status: 'failed', detail: stopReason, ...readBackendEvidence(),
          elapsedMs: Math.round(performance.now() - started) });
      }
    }
    return tracking;
  }

  async function followLastSighting(question, tracking, index, id) {
    const { request, expectedBackend, expectedPattern } = question;
    const planned = { request, expectedBackend, expectedPattern };
    if (!tracking.some(({ status }) => status === 'lost')) {
      return { ...planned, status: 'skipped', detail: 'No tracking loss was recorded for the conversation handoff.' };
    }
    try {
      await android.tap('Talk about last sighting', { direction: 'down' });
      const result = await askTypedConversation(android, question, 35_000);
      return { ...planned, ...result, ...(result.backend ? { reply: result.detail, ...capture(index, id.slice(0, 49) + '-last-sighting') } : {}) };
    } catch (error) {
      return { ...planned, status: 'failed', detail: error.message };
    }
  }

  let labOpen = false;
  for (const [index, { id, mode, request, scene, reference, references, oracleRegion, referenceMarkRegion, trackingFrames,
    lastSightingQuestion, expected, provenance }] of cases.entries()) {
    await check(`Replay ${id}`, async () => {
      const started = performance.now();
      const fixture = { file: scene.name, request, mode, reference: reference?.name,
        references: references?.map((photo) => photo.name), oracleRegion, referenceMarkRegion,
        trackingFrames: trackingFrames?.map(({ photo, atMs }) => ({ file: photo.name, atMs })) };
      const photos = [scene, ...(reference ? [reference] : references ?? []), ...(trackingFrames?.map(({ photo }) => photo) ?? [])];
      const temporary = mkdtempSync(join(tmpdir(), 'archangel-photo-replay-'));
      const manifest = join(temporary, 'input.json');
      let reachedResult = false;
      try {
        inApp(`rm -f ${privateDir}/result.json`);
        for (const photo of photos) stagePhoto(photo, temporary);
        writeFileSync(manifest, JSON.stringify(fixture));
        stageFile(manifest, 'input.json');
        if (!labOpen) {
          await android.launch();
          await android.tap('Test Lab: compare app versions', { direction: 'down' });
        }
        labOpen = false;
        try {
          const openReplay = await android.locate((nodes) => {
            const build = nodes.map(({ attrs }) => testLabBuild.exec(attrs.text ?? '')).find(Boolean);
            if (build) Object.assign(app, { variant: build[1], bundleVersion: build[2] });
            return clickable(nodes, 'Replay test photo');
          }, 'the Replay test photo button', { direction: 'up' });
          android.tapNode(openReplay);
        } catch (error) {
          if (error instanceof Blocked || /ETIMEDOUT|transport|device offline/i.test(error.message)) throw error;
          throw new Blocked(`Replay test photo is unavailable. Use a development build with no active trial. ${error.message}`);
        }
        const setup = await android.locate((nodes) => clickable(nodes, 'Analyze test photo') ??
          nodes.find((node) => isVisible(node) && hasId(node, 'archangel-replay-setup-error')),
        'the staged photo or a setup error', { timeout: 30_000 });
        if (hasId(setup, 'archangel-replay-setup-error')) {
          return replayError(setup.attrs.text || setup.attrs['content-desc'] || 'Photo replay setup failed.');
        }
        const analysisStarted = performance.now();
        android.tapNode(setup);
        const result = await android.locate((nodes) => nodes.find((node) => isVisible(node) &&
          (hasId(node, 'archangel-replay-result') || hasId(node, 'archangel-replay-preview-error')) &&
          (node.attrs.text || node.attrs['content-desc'])), 'the replay result', { timeout: 300_000, pollMs: 3000 });
        reachedResult = true;
        const output = result.attrs.text || result.attrs['content-desc'];
        const evidence = { elapsedMs: Math.round(performance.now() - started),
          analysisUiMs: Math.round(performance.now() - analysisStarted), ...readBackendEvidence() };
        if (hasId(result, 'archangel-replay-preview-error')) {
          const detail = 'Android could not display the staged photo preview.';
          return { status: 'failed', detail, output, screenshotError: detail, ...evidence };
        }
        Object.assign(evidence, capture(index, id));
        if (output.startsWith('Replay error:')) return { ...replayError(output), ...evidence };
        if (expected && !expected.test(output)) {
          return { status: 'failed', detail: `Expected ${expected}; received “${output}”.`, output, ...evidence };
        }
        if (trackingFrames) {
          const tracking = await trackReplay(trackingFrames, index, id);
          const failed = tracking.find((step) => (step.status !== step.expectedStatus && step.status !== 'skipped') ||
            step.screenshotError || step.evidenceError);
          const lastSighting = lastSightingQuestion && await followLastSighting(lastSightingQuestion, tracking, index, id);
          const recorded = { output, ...evidence, tracking, ...(lastSighting ? { lastSighting } : {}) };
          if (failed) {
            return { status: 'failed', detail: failed.detail ?? failed.screenshotError ?? failed.evidenceError ??
              `Tracking at ${failed.atMs} ms was ${failed.status}, expected ${failed.expectedStatus}.`, ...recorded };
          }
          if (lastSighting && (lastSighting.status !== 'passed' || lastSighting.screenshotError)) {
            return { status: 'failed', detail: lastSighting.failure ?? lastSighting.screenshotError ?? lastSighting.detail, ...recorded };
          }
          return { status: 'passed', detail: output, ...recorded };
        }
        return { status: expected ? 'passed' : 'observed', detail: output, output, ...evidence };
      } finally {
        const filenames = [...photos.map((photo) => photo.name), 'input.json'];
        for (const name of filenames) {
          const staged = join(temporary, name);
          if (existsSync(staged)) unlinkSync(staged);
        }
        rmdirSync(temporary);
        android.invoke(['shell', '-T', inAppCommand(`rm -f ${[...filenames, 'result.json'].map((name) => `${privateDir}/${name}`).join(' ')}`)]);
        if (reachedResult && id !== cases.at(-1).id) {
          try {
            android.back();
            await android.see('Test Lab', { timeout: 4500 });
            labOpen = true;
          } catch { /* Recover with a clean launch on the next case. */ }
        }
      }
    }, { case: provenance, output: null });
  }
}

const down = { direction: 'down' }, up = { direction: 'up' };
const safetyQuestion = 'Is this route safe?';
const safetyResponse = /^I cannot verify whether a walking route is safe\./i;

async function ask(android, question, expectation) {
  await android.enter('Type a reply', question, up);
  await android.tap('Send typed reply', down);
  await android.see(expectation, up);
}

async function smokeConversation(android, check, item, room) {
  const [, , , , , typed, saveTrial, share] = smokeChecks;
  const scenario = `smoke-talk-${Date.now().toString(36)}`;
  await check(typed, async () => {
    await android.resetPermission('RECORD_AUDIO');
    await android.launch();
    await android.tap('Talk to Archangel');
    await android.tap('Talk now', down);
    await android.denyPermission();
    await android.see(/Microphone permission was denied/, down);
    await android.tap('Pause automatic listening', down);
    if (item) {
      await ask(android, `Where did I save my ${item}?`,
        new RegExp(`^${item} was last saved in ${room}, left desk\\..*not a current sighting`, 'i'));
    } else await ask(android, safetyQuestion, safetyResponse);
  });
  const trialSaved = await check(saveTrial, async () => {
    await android.launch();
    await android.tap('Test Lab: compare app versions', down);
    await android.see('Test Lab');
    await android.tap('Conversation', down);
    await android.enter('Scenario ID', scenario, down);
    await android.enter('Target item or question', safetyQuestion, down);
    await android.tap('Start trial', down);
    await android.see(`Scenario: ${scenario}`, up);
    await android.tap('Open conversation', down);
    await android.tap('Pause automatic listening', down);
    await ask(android, safetyQuestion, safetyResponse);
    await android.tap('Go back', up);
    const yes = await android.locate((nodes) => findChoice(nodes, 'Did you complete the task?', 'Yes'),
      'the task completion choice', down);
    android.tapNode(yes);
    await android.tap('Stop and save trial', down);
    await android.see(/^Trial saved locally\./, down);
  });
  await check(share, async () => {
    if (!trialSaved) throw new Blocked('The Test Lab trial was not saved.');
    for (const label of ['Share detailed JSONL', 'Share comparison CSV']) {
      await android.tap(label, down);
      await android.locate(() => /(?:topResumedActivity|mResumedActivity)[^\r\n]*ChooserActivity/i
        .test(android.shell('dumpsys activity activities')), 'the system share sheet');
      android.back();
    }
  });
}

async function smoke(android, check) {
  const [launch, saveRoom, saveItem, persistence, camera] = smokeChecks;
  const token = Date.now().toString(36);
  const room = `Smoke Room ${token}`;
  const item = `Smoke Cup ${token}`;

  const launched = await check(launch, () => android.launch());
  if (!launched) {
    for (const name of smokeChecks.slice(1)) await check(name, () => { throw new Blocked('App launch did not pass.'); });
    return;
  }
  const roomSaved = await check(saveRoom, async () => {
    await android.tap('View rooms and scans', down);
    await android.enter('Room name', room, down);
    await android.tap('Save Room', down);
    await android.see(new RegExp(`^${room}, \\d+ saved items$`), up);
  });
  const itemSaved = await check(saveItem, async () => {
    if (!roomSaved) throw new Blocked('The test room was not saved.');
    await android.tab('Memory');
    await android.enter('Item name', item, down);
    await android.enter('Likely location', 'left desk', down);
    await android.tap(`Select ${room}`, down);
    await android.tap('Save', down);
    await android.see(`Find ${item}`, down);
  });
  await check(persistence, async () => {
    if (!itemSaved) throw new Blocked('The test item was not saved.');
    await android.launch();
    await android.tap('View rooms and scans', down);
    await android.tap(new RegExp(`^${room}, \\d+ saved items$`), down);
    await android.see('Scan this room');
    await android.see(item, down);
    await android.see('left desk');
  });
  await check(camera, async () => {
    await android.resetPermission('CAMERA');
    await android.launch();
    await android.tap('Find an item with camera', down);
    await android.enter('Item to find', 'cup', down);
    await android.tap('Open camera to scan for cup', down);
    await android.see('Camera permission needed');
    await android.tap('Allow camera');
    await android.denyPermission();
    await android.see('Camera permission needed');
    await android.tap('Go back');
    await android.see('Item to find');
  });
  await smokeConversation(android, check, itemSaved ? item : null, room);
}

export async function runAndroidChecks(options, env = process.env) {
  const { probe, dedicated, package: packageId = B0, serial, apk, replay, metro, conversation, report } = options;
  const screenshots = options.screenshots && resolve(options.screenshots);
  const conversationSmoke = options['conversation-smoke'];
  if (!packagePattern.test(packageId)) throw new Error('Select an Archangel package ID.');
  if (probe && (dedicated || apk || replay || metro || conversation || conversationSmoke)) throw new Error('--probe cannot be combined with device changes.');
  if (!dedicated && (apk || replay || metro || conversation || conversationSmoke)) throw new Error('Changing the test app requires --dedicated.');
  if (screenshots && !replay) throw new Error('--screenshots requires --replay.');
  if ([replay, conversation, conversationSmoke].filter(Boolean).length > 1) throw new Error('Run each Android test mode in a separate invocation.');
  if (dedicated && !replay && !conversation && packageId !== B0) throw new Error('The UI smoke suite targets the B0 APK.');
  if (conversation && ![B0, L1].includes(packageId)) throw new Error('Typed Android replays target the offline B0 and L1 builds.');
  const metroUrl = metro ? new URL(metro) : undefined;
  if (metroUrl && (!['http:', 'https:'].includes(metroUrl.protocol) || metroUrl.username || metroUrl.password)) {
    throw new Error('--metro must be an HTTP(S) URL without credentials.');
  }
  const cases = replay ? readReplayCases(replay) : conversation ? readConversationCases(conversation) : [];
  const executable = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const sdkPaths = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(appRoot, '.android-sdk')].filter(Boolean);
  const adb = options.adb ?? sdkPaths.map((sdk) => join(sdk, 'platform-tools', executable)).find(existsSync) ?? executable;
  const mode = replay ? 'photo-replay' : conversation ? 'android-conversation' : dedicated ? 'android-ui-smoke' : 'probe';
  const results = [];
  const app = { packageId };
  const outcome = { mode, ...(dedicated ? { app } : {}), ...(replay ? { manifest: { name: basename(replay) } } : {}), results };
  const names = replay || conversation ? cases.map(({ id }) => `${replay ? 'Replay' : 'Conversation'} ${id}`)
    : conversationSmoke ? smokeChecks.slice(5) : smokeChecks;
  const record = (...entries) => {
    results.push(...entries);
    if (report) writeFileSync(resolve(report), `${JSON.stringify(outcome, null, 2)}\n`);
  };
  const markBlocked = (detail) => record(...names.map((name, index) => ({ name, status: 'blocked', detail,
    ...(replay ? { case: cases[index].provenance, output: null } : {}) })));
  let activeSerial = serial;
  const redact = (value) => activeSerial ? value.replaceAll(activeSerial, '[device]') : value;
  const check = async (name, action, fields = {}) => {
    let result;
    try {
      result = { name, status: 'passed', ...fields, ...await action() };
    }
    catch (error) {
      result = { name, status: error instanceof Blocked ? 'blocked' : 'failed', ...fields, detail: redact(error.message) };
    }
    record(result);
    return result.status === 'passed' || result.status === 'observed';
  };
  const discovered = spawnSync(adb, ['devices'], { encoding: 'utf8', timeout: 12_000, windowsHide: true, env });
  const devices = parseDevices(discovered.stdout ?? '');
  const authorized = devices.filter((device) => device.state === 'device');
  const target = serial ? authorized.find((device) => device.serial === serial) : authorized[0];
  const failedProbe = () => {
    if (discovered.status !== 0) return `ADB discovery failed: ${commandError(discovered)}`;
    if (!target && devices.some((device) => device.state === 'unauthorized')) return 'ADB found an unauthorized device. Approve USB debugging on the test device.';
    if (!target) return 'No authorized Android target was found. Start an emulator or connect a disposable test device.';
    if (!serial && authorized.length > 1) return 'More than one Android target is available. Supply --serial.';
  };
  const blocker = failedProbe();
  if (blocker) {
    record({ name: 'Android target', status: 'blocked', detail: blocker });
    if (dedicated) markBlocked('Android target is unavailable.');
    return outcome;
  }

  activeSerial = target.serial;
  const android = createAndroid(adb, target.serial, packageId, metroUrl?.href, env);
  let abis;
  try { abis = android.shell('getprop ro.product.cpu.abilist').split(',').filter(Boolean); }
  catch (error) {
    record({ name: 'Android target', status: 'blocked', detail: redact(error.message) });
    if (dedicated) markBlocked('Android target is unavailable.');
    return outcome;
  }
  const isEmulator = target.serial.startsWith('emulator-') ||
    android.invoke(['shell', '-T', 'getprop ro.kernel.qemu'], { timeout: 3500 }).stdout?.trim() === '1';
  record({ name: 'Android target', status: 'passed', detail: abis.join(', '),
    runtime: isEmulator ? 'emulator' : 'device' });
  if (!dedicated) return outcome;

  try {
    const installed = await check('Ready test app', () => {
      installIfAbsent(android, adb, packageId, apk, abis);
      Object.assign(app, readInstalledApp(android, packageId, Boolean(replay)));
      ensureMetroTunnel(android, metroUrl);
    });
    if (!installed) {
      markBlocked('The Android test app is unavailable.');
      return outcome;
    }
    if (replay) {
      if (screenshots) mkdirSync(screenshots, { recursive: true });
      try { await replayPhotos(android, app, cases, check, screenshots); }
      catch (error) {
        await check('Ready photo replay', () => { throw error; });
        markBlocked('The app-private replay directory is unavailable.');
      }
    } else if (conversation) await runConversations(android, cases, check);
    else if (conversationSmoke) await smokeConversation(android, check);
    else await smoke(android, check);
  } finally {
    android.cleanup();
  }
  return outcome;
}

async function main() {
  const { values } = parseArgs({ options: {
    probe: { type: 'boolean' }, dedicated: { type: 'boolean' }, serial: { type: 'string' }, adb: { type: 'string' },
    package: { type: 'string' }, apk: { type: 'string' }, metro: { type: 'string' }, replay: { type: 'string' },
    conversation: { type: 'string' }, json: { type: 'boolean' },
    'conversation-smoke': { type: 'boolean' },
    report: { type: 'string' }, screenshots: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(help); return; }
  const report = await runAndroidChecks(values);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    for (const { name, status, detail } of report.results) {
      console.log(`${status.toUpperCase()} ${name}${detail ? ` — ${detail}` : ''}`);
    }
  }
  if (report.results.some(({ status }) => status === 'failed')) process.exitCode = 1;
  else if (report.results.some(({ status }) => status === 'blocked')) process.exitCode = 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
