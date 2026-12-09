import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRate, parseLoudness, parseVolume, parseBlack, parseFreeze, errorTail, decodeErrors } from '../src/parse.mjs';
import { containerOf } from '../src/gate.mjs';

test('parseRate reads ffprobe frame rates', () => {
  assert.equal(parseRate('60/1'), 60);
  assert.ok(Math.abs(parseRate('30000/1001') - 29.97) < 0.001);
  assert.equal(parseRate('25'), 25);
  assert.equal(parseRate('0/0'), null);
  assert.equal(parseRate(undefined), null);
});

const EBUR128 = `[Parsed_ebur128_3 @ 0x7836340875c0] Summary:

  Integrated loudness:
    I:         -14.0 LUFS
    Threshold: -24.2 LUFS

  Loudness range:
    LRA:         1.5 LU
    Threshold: -34.1 LUFS
    LRA low:   -14.9 LUFS
    LRA high:  -13.4 LUFS

  True peak:
    Peak:       -1.9 dBFS`;

test('parseLoudness reads the EBU R128 summary', () => {
  assert.deepEqual(parseLoudness(EBUR128), { integratedLufs: -14, loudnessRange: 1.5, truePeakDb: -1.9 });
  assert.equal(parseLoudness('no summary here'), null);
  const silent = EBUR128.replace('-14.0 LUFS', '-70.0 LUFS').replace('-1.9 dBFS', '-inf dBFS');
  assert.equal(parseLoudness(silent).truePeakDb, -Infinity);
});

test('parseVolume reads volumedetect', () => {
  const log = '[Parsed_volumedetect_2 @ 0x1] mean_volume: -17.0 dB\n[Parsed_volumedetect_2 @ 0x1] max_volume: -1.9 dB';
  assert.deepEqual(parseVolume(log), { meanVolumeDb: -17, maxVolumeDb: -1.9 });
  assert.deepEqual(parseVolume(''), { meanVolumeDb: null, maxVolumeDb: null });
});

test('parseBlack lists every black stretch', () => {
  const log = '[blackdetect @ 0x1] black_start:0 black_end:0.5 black_duration:0.5\n'
    + '[blackdetect @ 0x1] black_start:10.2 black_end:12.466667 black_duration:2.266667';
  assert.deepEqual(parseBlack(log), [
    { start: 0, end: 0.5, duration: 0.5 },
    { start: 10.2, end: 12.466667, duration: 2.266667 },
  ]);
});

test('parseFreeze closes a freeze that lasts until the end of the file', () => {
  const log = [
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 1',
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 1.5',
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 2.5',
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 4',
  ].join('\n');
  assert.deepEqual(parseFreeze(log, 6), [
    { start: 1, end: 2.5, duration: 1.5 },
    { start: 4, end: 6, duration: 2, untilEnd: true },
  ]);
});

test('errorTail keeps the cause and drops log noise', () => {
  const log = [
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'corrupt.mp4':",
    '[h264 @ 0x6502ac53bb40] Invalid NAL unit size (-1145169197 > 8714).',
    '[h264 @ 0x6502ad0775c0] Invalid NAL unit size (-1145169197 > 8714).',
    '[h264 @ 0x6502acfac640] error while decoding MB 33 15',
    'Conversion failed!',
  ].join('\n');
  assert.equal(errorTail(log), 'Invalid NAL unit size (-1145169197 > 8714). | error while decoding MB 33 15');
});

test('containerOf separates MP4 from MOV and MKV from WebM', () => {
  const isoMp4 = { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', tags: { major_brand: 'isom' } };
  const quicktime = { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', tags: { major_brand: 'qt  ' } };
  assert.equal(containerOf(isoMp4, 'a.mp4'), 'mp4');
  assert.equal(containerOf(quicktime, 'a.mov'), 'mov');
  assert.equal(containerOf({ format_name: 'matroska,webm' }, 'a.webm'), 'webm');
  assert.equal(containerOf({ format_name: 'matroska,webm' }, 'a.mkv'), 'mkv');
  assert.equal(containerOf({ format_name: 'avi' }, 'a.avi'), 'avi');
});

test('decodeErrors finds error-level lines that older FFmpeg logs but does not exit on', () => {
  const log = [
    '[h264 @ 0x5827a80de600] [error] Invalid NAL unit size (-1145169197 > 8714).',
    '[Parsed_volumedetect_1 @ 0x795dfc006e80] [info] mean_volume: -17.0 dB',
    '[aac @ 0x5827a8d2b940] [warning] some warning',
    '[aac @ 0x5827a8d2b940] [error] channel element 2.2 is not allocated',
  ].join('\n');
  const errors = decodeErrors(log);
  assert.equal(errors.length, 2);
  assert.equal(errorTail(errors.join('\n')), 'Invalid NAL unit size (-1145169197 > 8714). | channel element 2.2 is not allocated');
  assert.deepEqual(decodeErrors('[info] all good'), []);
});
