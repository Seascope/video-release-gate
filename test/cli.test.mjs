import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasFfmpeg, fixture, fixtureDir } from './fixtures.mjs';

const BIN = fileURLToPath(new URL('../bin/video-release-gate', import.meta.url));
const skip = hasFfmpeg ? false : 'ffmpeg and ffprobe are not installed';

function cli(args, env = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '', ...env } });
  return { code: result.status, out: result.stdout, err: result.stderr };
}
const out = (name) => path.join(fixtureDir, name);

test('exit 0 on pass, 1 on failure', { skip }, () => {
  assert.equal(cli(['-p', 'youtube-shorts', fixture('short.mp4')]).code, 0);
  const failed = cli(['-p', 'youtube-shorts', fixture('short.mp4'), fixture('small.mp4')]);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /1\/2 file\(s\) passed/);
});

test('--strict fails on warnings', { skip }, () => {
  const policy = out('quiet-policy.json');
  fs.writeFileSync(policy, JSON.stringify({ extends: 'youtube-shorts', video: { width: 320, height: 240 } }));
  assert.equal(cli(['-c', policy, fixture('quiet.mp4')]).code, 0);
  assert.equal(cli(['-c', policy, '--strict', fixture('quiet.mp4')]).code, 1);
});

test('writes JSON and JUnit reports', { skip }, () => {
  const json = out('report.json');
  const junit = out('report.xml');
  const { code } = cli(['-p', 'youtube-shorts', '-q', '--json', json, '--junit', junit, fixture('small.mp4')]);
  assert.equal(code, 1);
  const report = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.equal(report.passed, false);
  assert.equal(report.policy.name, 'youtube-shorts');
  assert.equal(report.files[0].checks.find((c) => c.id === 'video.resolution').status, 'fail');
  const xml = fs.readFileSync(junit, 'utf8');
  assert.match(xml, /^<\?xml version="1.0"/);
  assert.match(xml, /<testcase classname="[^"]+small\.mp4" name="video\.resolution" time="0">\n\s+<failure /);
  assert.match(xml, /<testsuites name="video-release-gate" tests="\d+" failures="1">/);
});

test('fills the GitHub job summary and step output', { skip }, () => {
  const summary = out('summary.md');
  const output = out('output.txt');
  cli(['-p', 'youtube-shorts', '-q', fixture('short.mp4')], { GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output });
  assert.match(fs.readFileSync(summary, 'utf8'), /### video-release-gate: 1\/1 passed/);
  assert.equal(fs.readFileSync(output, 'utf8'), 'passed=true\n');
});

test('a directory is searched for video files', { skip }, () => {
  const folder = out('release');
  fs.mkdirSync(path.join(folder, 'nested'), { recursive: true });
  fs.copyFileSync(fixture('short.mp4'), path.join(folder, 'nested', 'a.mp4'));
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'ignored');
  const result = cli(['-p', 'youtube-shorts', '-f', 'json', folder]);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.out).files.map((f) => path.basename(f.file)), ['a.mp4']);
});

test('usage errors exit 2', () => {
  assert.equal(cli(['-p', 'nope', 'x.mp4']).code, 2);
  assert.equal(cli(['x.mp4']).code, 2);
  assert.equal(cli(['-p', 'youtube-shorts']).code, 2);
  assert.equal(cli(['-p', 'youtube-shorts', '-f', 'yaml', 'x.mp4']).code, 2);
  assert.equal(cli(['--bogus']).code, 2);
});

test('a missing ffmpeg is reported as an environment error', () => {
  const result = cli(['-p', 'youtube-shorts', BIN], { FFPROBE_PATH: '/no/such/ffprobe' });
  assert.equal(result.code, 2);
  assert.match(result.err, /\/no\/such\/ffprobe was not found/);
});

test('--list-presets, --print-policy and --version', () => {
  assert.match(cli(['--list-presets']).out, /youtube-shorts\s+Vertical 1080x1920/);
  assert.equal(JSON.parse(cli(['-p', 'web-mp4', '--print-policy']).out).video.codecs[0], 'h264');
  assert.match(cli(['--version']).out, /^\d+\.\d+\.\d+\n$/);
});
