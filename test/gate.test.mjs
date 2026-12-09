import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFile } from '../src/gate.mjs';
import { PRESETS, mergePolicy } from '../src/policy.mjs';
import { hasFfmpeg, fixture } from './fixtures.mjs';

const skip = hasFfmpeg ? false : 'ffmpeg and ffprobe are not installed';
const status = (result, id) => result.checks.find((c) => c.id === id)?.status;
const failed = (result) => result.checks.filter((c) => c.status === 'fail').map((c) => c.id);

// A small-frame policy for fixtures that do not need the 1080x1920 Shorts size.
const SMALL = mergePolicy(PRESETS['youtube-shorts'], {
  video: { width: 320, height: 240, maxFrozenSeconds: 1 },
  warnOnly: [],
});

test('a correct Short passes the youtube-shorts preset', { skip }, async () => {
  const result = await checkFile(fixture('short.mp4'), PRESETS['youtube-shorts']);
  assert.deepEqual(failed(result), []);
  assert.equal(result.passed, true);
  assert.equal(result.media.video.width, 1080);
  assert.equal(result.media.audio.channels, 2);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(result.measurements.integratedLufs - -14) <= 1, `measured ${result.measurements.integratedLufs} LUFS`);
  assert.equal(status(result, 'integrity'), 'pass');
});

test('the wrong frame size fails video.resolution', { skip }, async () => {
  const result = await checkFile(fixture('small.mp4'), PRESETS['youtube-shorts']);
  assert.deepEqual(failed(result), ['video.resolution']);
  assert.match(result.checks.find((c) => c.id === 'video.resolution').message, /320x240 \(expected 1080x1920\)/);
});

test('silent audio fails audio.silence', { skip }, async () => {
  const result = await checkFile(fixture('silent.mp4'), SMALL);
  assert.ok(failed(result).includes('audio.silence'));
  assert.ok(failed(result).includes('audio.loudness'));
});

test('warnOnly turns a loudness miss into a warning that still passes', { skip }, async () => {
  const policy = mergePolicy(SMALL, { warnOnly: ['audio.loudness'] });
  const result = await checkFile(fixture('quiet.mp4'), policy);
  assert.equal(status(result, 'audio.loudness'), 'warn');
  assert.equal(result.passed, true);
});

test('a long black stretch fails video.black and reports where it is', { skip }, async () => {
  const policy = mergePolicy(SMALL, { audio: { required: false } });
  const result = await checkFile(fixture('black-intro.mp4'), policy);
  assert.equal(status(result, 'video.black'), 'fail');
  const [segment] = result.measurements.blackSegments;
  assert.equal(segment.start, 0);
  assert.ok(segment.duration > 2 && segment.duration <= 2.6, `black for ${segment.duration} s`);
});

test('a freeze that runs to the end of the file fails video.frozen', { skip }, async () => {
  const policy = mergePolicy(SMALL, { audio: { required: false }, video: { maxBlackSeconds: null } });
  const result = await checkFile(fixture('frozen-end.mp4'), policy);
  assert.equal(status(result, 'video.frozen'), 'fail');
  const segment = result.measurements.frozenSegments.at(-1);
  assert.equal(segment.untilEnd, true);
  assert.ok(segment.duration >= 1.5, `frozen for ${segment.duration} s`);
});

test('corrupt media data fails decode even though ffprobe reads the header', { skip }, async () => {
  const policy = mergePolicy(PRESETS['web-mp4'], { audio: { minMeanVolumeDb: -45 } });
  const result = await checkFile(fixture('corrupt.mp4'), policy);
  assert.equal(status(result, 'probe'), 'pass');
  assert.equal(status(result, 'decode'), 'fail');
  assert.match(result.checks.find((c) => c.id === 'decode').message, /Invalid|error/i);
  assert.equal(status(result, 'audio.silence'), 'skip');
});

test('a missing audio stream fails audio.stream', { skip }, async () => {
  const result = await checkFile(fixture('no-audio.mp4'), SMALL);
  assert.deepEqual(failed(result), ['audio.stream']);
});

test('a QuickTime file is not accepted as MP4', { skip }, async () => {
  const result = await checkFile(fixture('clip.mov'), SMALL);
  assert.equal(result.media.container, 'mov');
  assert.deepEqual(failed(result), ['container']);
});

test('an exact duration is checked with its tolerance', { skip }, async () => {
  const ok = await checkFile(fixture('small.mp4'), mergePolicy(SMALL, { duration: { expected: 2, tolerance: 0.1 } }));
  assert.equal(status(ok, 'duration'), 'pass');
  const off = await checkFile(fixture('small.mp4'), mergePolicy(SMALL, { duration: { expected: 3, tolerance: 0.1 } }));
  assert.equal(status(off, 'duration'), 'fail');
});

test('a file that is not media fails probe; a missing file fails file', { skip }, async () => {
  const text = await checkFile(fixture('not-video.mp4'), SMALL);
  assert.deepEqual(failed(text), ['probe']);
  const missing = await checkFile('/no/such/file.mp4', SMALL);
  assert.deepEqual(failed(missing), ['file']);
});
