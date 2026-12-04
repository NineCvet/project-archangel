import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { decodedFrameSeconds, parseVideoReplayArgs, prepareVideoReplay, selectReplayTimestamps } from './prepare-video-replay.mjs';

const requiredArgs = ['--input', 'room clip.mp4', '--out', 'observations'];

test('video arguments keep user-selected times and distinguish item cases from scene review', () => {
  const defaults = parseVideoReplayArgs(requiredArgs, {});
  assert.equal(defaults.input, resolve('room clip.mp4'));
  assert.equal(defaults.count, 6);
  assert.equal(defaults.request, undefined);
  assert.equal(defaults.ffmpeg, 'ffmpeg');
  const options = parseVideoReplayArgs([...requiredArgs, '--at', '0', '--at', '2.025',
    '--request', '  Find my Stanley Cup  ', '--ffmpeg', 'chosen-ffmpeg'], {
    ARCHANGEL_FFMPEG: 'other-ffmpeg', ARCHANGEL_FFPROBE: 'chosen-ffprobe',
  });
  assert.deepEqual(options.at, [0, 2.025]);
  assert.equal(options.request, 'Find my Stanley Cup');
  assert.equal(options.ffmpeg, 'chosen-ffmpeg');
  assert.equal(options.ffprobe, 'chosen-ffprobe');
});

test('video arguments reject impossible times and unbounded extraction requests', () => {
  assert.throws(() => parseVideoReplayArgs(['--input', 'clip']), /--input and --out/);
  assert.throws(() => parseVideoReplayArgs([...requiredArgs, '--at=-0.1']), /nonnegative/);
  assert.throws(() => parseVideoReplayArgs([...requiredArgs, '--at', '0.0000001']), /six decimals/);
  assert.throws(() => parseVideoReplayArgs([...requiredArgs, '--at', '0.2', '--at', '0.20']), /unique/);
  assert.throws(() => parseVideoReplayArgs([...requiredArgs, '--at', '0', '--count', '2']), /--at or --count/);
  assert.throws(() => parseVideoReplayArgs([...requiredArgs, '--count', '41']), /integer from 1 to 40/);
  assert.throws(() => parseVideoReplayArgs([...requiredArgs, '--request', '   ']), /item request/);
});

test('the preview uses the video track window and available frame count', () => {
  const metadata = { streams: [{ start_time: '5.5', duration: '2.5', nb_frames: '2' }],
    format: { start_time: '5', duration: '4.5' } };
  assert.deepEqual(selectReplayTimestamps(metadata, { count: 6 }), [0.5, 1.75]);
  assert.deepEqual(selectReplayTimestamps(metadata, { at: [2.85, 0] }), [2.85, 0]);
  assert.throws(() => selectReplayTimestamps(metadata, { at: [3] }), /before 3 seconds/);
  assert.throws(() => selectReplayTimestamps({ streams: [] }, { count: 6 }), /No video track/);
  assert.throws(() => selectReplayTimestamps({ streams: [{}] }, { count: 6 }), /duration is unavailable/);
  assert.deepEqual(selectReplayTimestamps({ streams: [{}] }, { at: [0.1] }), [0.1]);
});

test('decoded timestamps come from frame PTS ticks even when FFmpeg rounds displayed seconds', () => {
  const log = '[Parsed_showinfo_0 @ 00] config in time_base: 1/90000, frame_rate: 30000/1001\r\n' +
    '[Parsed_showinfo_0 @ 00] n: 0 pts: 123456789 pts_time:1371.74 duration: 1\r\n' +
    '[Parsed_showinfo_0 @ 00] n: 1 pts: 123456790 pts_time:1371.74 duration: 1';
  assert.equal(decodedFrameSeconds(log), 123456789 / 90000);
  assert.equal(decodedFrameSeconds(log.replace('pts: 123456789', 'pts: -1')), null);
  assert.equal(decodedFrameSeconds('Output file is empty.'), null);
});

test('a failed probe cleans its staging copy and preserves the source and an existing output directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'archangel-video-test-'));
  const input = join(directory, 'fixture.mp4');
  const existing = join(directory, 'existing');
  const marker = join(existing, 'keep.txt');
  const options = { input, count: 6, out: join(directory, 'new-output'), ffprobe: join(directory, 'missing-ffprobe') };
  await writeFile(input, 'original bytes');
  await mkdir(existing);
  await writeFile(marker, 'keep existing evidence');
  try {
    await assert.rejects(prepareVideoReplay({ ...options, out: existing }), /Choose a new output directory/);
    await assert.rejects(prepareVideoReplay(options), /Could not run.*missing-ffprobe/);
    assert.deepEqual((await readdir(directory)).sort(), ['existing', 'fixture.mp4']);
    assert.equal(await readFile(input, 'utf8'), 'original bytes');
    assert.equal(await readFile(marker, 'utf8'), 'keep existing evidence');
  } finally {
    await unlink(marker);
    await rmdir(existing);
    await unlink(input);
    await rmdir(directory);
  }
});
