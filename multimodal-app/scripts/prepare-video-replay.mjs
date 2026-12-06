import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const maxFrames = 40;
const maxSide = 1280;
const videoInput = ['-protocol_whitelist', 'file', '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,asf,flv,ogg'];
const usage = `Usage: node scripts/prepare-video-replay.mjs --input <video> --out <new-directory>
  [--at <seconds> ... | --count <1–40>] [--request <item-request>]
  [--ffmpeg <executable>] [--ffprobe <executable>]

By default, extract up to six evenly spaced frames for ungraded scene review.
Use --request to create ungraded item-search cases. Repeat --at to choose times.
The generated cases.json records both the requested and decoded frame times.`;

export function parseVideoReplayArgs(args, env = process.env) {
  const { values } = parseArgs({ args, options: {
    input: { type: 'string' }, out: { type: 'string' },
    at: { type: 'string', multiple: true }, count: { type: 'string' }, request: { type: 'string' },
    ffmpeg: { type: 'string' }, ffprobe: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return { help: true };
  if (!values.input?.trim() || !values.out?.trim()) throw new Error('Provide --input and --out.');
  if (values.at && values.count !== undefined) throw new Error('Use --at or --count.');
  if (values.at?.length > maxFrames) throw new Error(`Choose up to ${maxFrames} timestamps.`);
  const at = values.at?.map((value) => {
    if (!/^\d+(?:\.\d{1,6})?$/.test(value) || !Number.isFinite(Number(value))) {
      throw new Error('--at needs a nonnegative time in seconds with up to six decimals.');
    }
    return Number(value);
  });
  if (at && new Set(at).size !== at.length) throw new Error('Choose unique timestamps.');
  const count = Number(values.count ?? 6);
  if (!Number.isInteger(count) || count < 1 || count > maxFrames) {
    throw new Error(`--count needs an integer from 1 to ${maxFrames}.`);
  }
  const request = values.request?.trim();
  if (values.request !== undefined && !request) throw new Error('Enter an item request after --request.');
  return {
    input: resolve(values.input), out: resolve(values.out), at, count, request,
    ffmpeg: values.ffmpeg ?? env.ARCHANGEL_FFMPEG ?? 'ffmpeg',
    ffprobe: values.ffprobe ?? env.ARCHANGEL_FFPROBE ?? 'ffprobe',
  };
}

async function runTool(binary, args) {
  try {
    return await run(binary, args, { windowsHide: true, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`Could not run ${binary}. Put FFmpeg and FFprobe on PATH or provide --ffmpeg and --ffprobe.`, { cause: error });
    }
    const detail = typeof error.stderr === 'string' ? error.stderr.trim().split(/\r?\n/).at(-1) : '';
    throw new Error(`${basename(binary)} failed${detail ? `: ${detail}` : '.'}`, { cause: error });
  }
}

export function selectReplayTimestamps(metadata, { at, count }) {
  const stream = metadata.streams?.[0];
  if (!stream) throw new Error('No video track was found.');
  const start = Number(stream.start_time) - Number(metadata.format?.start_time);
  const first = Number.isFinite(start) && start > 0 ? start : 0;
  const length = Number(stream.duration);
  const end = Number.isFinite(length) && length > 0 ? first + length : Number(metadata.format?.duration);
  if (!(end > first && Number.isFinite(end))) {
    if (at) return at;
    throw new Error('The video duration is unavailable. Provide one or more --at timestamps.');
  }
  if (at) {
    if (at.some((seconds) => seconds >= end)) throw new Error(`Choose times before ${end} seconds.`);
    return at;
  }
  const knownFrames = Number(stream.nb_frames);
  const size = Number.isInteger(knownFrames) && knownFrames > 0 ? Math.min(knownFrames, count) : count;
  return Array.from({ length: size }, (_, index) => first + (end - first) * index / size);
}

export function decodedFrameSeconds(log) {
  const timeBase = log.match(/Parsed_showinfo_\d+[^\r\n]*config in time_base:\s*(\d+)\/(\d+)/);
  const frame = log.match(/Parsed_showinfo_\d+[^\r\n]*\bn:\s*0\s+pts:\s*(-?\d+)\s+pts_time:/);
  if (!timeBase || !frame) return null;
  const seconds = Number(frame[1]) * Number(timeBase[1]) / Number(timeBase[2]);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

async function extractFrame(ffmpeg, input, output, seconds, seek = true) {
  const time = seconds.toFixed(6);
  const scale = `scale=w='min(${maxSide},iw)':h='min(${maxSide},ih)':force_original_aspect_ratio=decrease`;
  const filters = `${seek ? '' : `select='gte(t,${time})',`}showinfo=checksum=0,${scale}`;
  const { stderr } = await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'info', '-nostdin', ...videoInput,
    '-copyts', '-start_at_zero', ...(seek ? ['-ss', time] : []), '-i', input, '-map', '0:V:0',
    '-vf', filters, '-frames:v', '1', '-an', '-sn', '-dn', '-map_metadata', '-1', '-threads', '1',
    '-c:v', 'png', '-f', 'image2', '-update', '1', '-n', output]);
  const frameSeconds = decodedFrameSeconds(stderr);
  const frame = await stat(output).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  if (frameSeconds !== null && frameSeconds + 0.000001 >= seconds && frame?.size > 0) return frameSeconds;
  if (frame) await unlink(output);
  // A transport stream or weak container index can fail to seek to an available frame.
  if (seek) return extractFrame(ffmpeg, input, output, seconds, false);
  throw new Error(`No timestamped frame was decoded at or after ${seconds} seconds. Choose an earlier time.`);
}

export async function prepareVideoReplay(options) {
  const { input, out, request, ffmpeg, ffprobe } = options;
  if (!(await stat(input)).isFile()) throw new Error('Provide a local video file.');
  if (await lstat(out).catch((error) => { if (error.code !== 'ENOENT') throw error; })) {
    throw new Error('Choose a new output directory.');
  }
  await mkdir(dirname(out), { recursive: true });
  const staging = await mkdtemp(join(dirname(out), '.archangel-video-'));
  const snapshot = join(staging, `source${extname(input)}`);
  let published = false;
  try {
    // The files decoded by FFmpeg and hashed for evidence are the same local snapshot.
    await copyFile(input, snapshot);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(snapshot)) hash.update(chunk);
    const video = { name: basename(input), bytes: (await stat(snapshot)).size, sha256: hash.digest('hex') };
    const { stdout } = await runTool(ffprobe, ['-v', 'error', ...videoInput, '-select_streams', 'V:0',
      '-show_entries', 'stream=start_time,duration,nb_frames:format=start_time,duration', '-of', 'json', snapshot]);
    const timestamps = selectReplayTimestamps(JSON.parse(stdout), options);
    const cases = [];
    for (const seconds of timestamps) {
      const requestedSeconds = Number(seconds.toFixed(6));
      const id = `video-frame-${String(cases.length + 1).padStart(3, '0')}`;
      const file = `${id}.png`;
      const frameSeconds = await extractFrame(ffmpeg, snapshot, join(staging, file), requestedSeconds);
      cases.push({ id, file, mode: request ? 'item' : 'scene', ...(request ? { request } : {}),
        source: { kind: 'video-frame', video, requestedSeconds, frameSeconds } });
    }
    await unlink(snapshot);
    await writeFile(join(staging, 'cases.json'), `${JSON.stringify(cases, null, 2)}\n`, 'utf8');
    await rename(staging, out);
    published = true;
    return { cases, manifest: join(out, 'cases.json') };
  } finally {
    if (!published) {
      for (const name of await readdir(staging)) await unlink(join(staging, name));
      await rmdir(staging);
    }
  }
}

async function main() {
  const options = parseVideoReplayArgs(process.argv.slice(2));
  if (options.help) { console.log(usage); return; }
  const result = await prepareVideoReplay(options);
  console.log(`Prepared ${result.cases.length} frames. Replay manifest: ${result.manifest}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
