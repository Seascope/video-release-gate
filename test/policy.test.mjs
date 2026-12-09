import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PRESETS, PolicyError, resolvePolicy, mergePolicy } from '../src/policy.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrg-policy-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const write = (name, data) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  return file;
};

test('a preset resolves to a copy that callers can change safely', async () => {
  const { name, policy } = await resolvePolicy({ preset: 'youtube-shorts' });
  assert.equal(name, 'youtube-shorts');
  policy.video.width = 1;
  assert.equal(PRESETS['youtube-shorts'].video.width, 1080);
});

test('a missing or unknown preset is a usage error', async () => {
  await assert.rejects(resolvePolicy({}), PolicyError);
  await assert.rejects(resolvePolicy({ preset: 'tiktok-9000' }), /Unknown preset "tiktok-9000"/);
});

test('a policy file extends a preset, and null switches a check off', async () => {
  const file = write('extends.json', { extends: 'youtube-shorts', duration: { max: 60 }, video: { maxBlackSeconds: null } });
  const { policy } = await resolvePolicy({ policyFile: file });
  assert.equal(policy.duration.max, 60);
  assert.equal(policy.duration.min, 1);
  assert.equal(policy.video.maxBlackSeconds, null);
  assert.equal(policy.video.width, 1080);
});

test('a policy file can extend another policy file', async () => {
  write('team.json', { extends: 'youtube-landscape', maxSizeMB: 500 });
  const file = write('project.json', { extends: './team.json', video: { fps: 30 } });
  const { policy } = await resolvePolicy({ policyFile: file });
  assert.equal(policy.maxSizeMB, 500);
  assert.equal(policy.video.fps, 30);
  assert.equal(policy.video.width, 1920);
});

test('a policy without "extends" is laid over --preset', async () => {
  const file = write('plain.json', { audio: { channels: 1 } });
  const { policy } = await resolvePolicy({ preset: 'youtube-shorts', policyFile: file });
  assert.equal(policy.audio.channels, 1);
  assert.equal(policy.audio.codecs[0], 'aac');
});

test('typos and wrong types are refused instead of silently ignored', async () => {
  await assert.rejects(resolvePolicy({ policyFile: write('typo.json', { video: { widht: 1080 } }) }), /Unknown policy key video\.widht/);
  await assert.rejects(resolvePolicy({ policyFile: write('type.json', { duration: { max: '60' } }) }), /duration\.max must be a number/);
  await assert.rejects(resolvePolicy({ policyFile: write('warn.json', { warnOnly: ['audio.lufs'] }) }), /unknown check "audio\.lufs"/);
  await assert.rejects(resolvePolicy({ policyFile: write('bad.json', '{ not json') }), /not valid JSON/);
  await assert.rejects(resolvePolicy({ policyFile: path.join(dir, 'missing.json') }), /Cannot read policy/);
});

test('a circular extends chain is reported', async () => {
  write('a.json', { extends: './b.json' });
  const file = write('b.json', { extends: './a.json' });
  await assert.rejects(resolvePolicy({ policyFile: file }), /circular/);
});

test('mergePolicy merges objects and replaces lists', () => {
  assert.deepEqual(
    mergePolicy({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [3] }, d: null }),
    { a: { b: 1, c: [3] }, d: null },
  );
});
