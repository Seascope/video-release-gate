// Generates small test videos with ffmpeg's lavfi sources, so the repository holds no media.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const hasFfmpeg = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version']).status === 0);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-release-gate-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
export const fixtureDir = dir;

const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const AAC = ['-c:a', 'aac', '-ac', '2'];
// A 440 Hz sine raised 7.8 dB measures about -14 LUFS in stereo.
const TONE = (seconds, gain = '7.8dB') => ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-af', `volume=${gain}`];
const PICTURE = (size, seconds, rate = 30) => ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`];

const RECIPES = {
  'short.mp4': [...PICTURE('1080x1920', 2), ...TONE(2), ...ENCODE, ...AAC],
  'small.mp4': [...PICTURE('320x240', 2), ...TONE(2), ...ENCODE, ...AAC],
  'quiet.mp4': [...PICTURE('320x240', 2), ...TONE(2, '-20dB'), ...ENCODE, ...AAC],
  'silent.mp4': [...PICTURE('320x240', 2), '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '2', ...ENCODE, ...AAC],
  'no-audio.mp4': [...PICTURE('320x240', 2), ...ENCODE],
  'clip.mov': [...PICTURE('320x240', 2), ...TONE(2), ...ENCODE, ...AAC],
  'black-intro.mp4': ['-f', 'lavfi', '-i', 'color=black:size=320x240:rate=30:duration=2.5', ...PICTURE('320x240', 1),
    '-filter_complex', '[0][1]concat=n=2:v=1:a=0', ...ENCODE],
  'frozen-end.mp4': [...PICTURE('320x240', 1), '-f', 'lavfi', '-i', 'color=red:size=320x240:rate=30:duration=2',
    '-filter_complex', '[0][1]concat=n=2:v=1:a=0', ...ENCODE],
  'faststart.mp4': [...PICTURE('640x360', 4), ...TONE(4), ...ENCODE, ...AAC, '-movflags', '+faststart'],
};

const made = new Map();

export function fixture(name) {
  if (made.has(name)) return made.get(name);
  const out = path.join(dir, name);
  if (name === 'corrupt.mp4') {
    // Overwrite bytes in the middle of the media data: ffprobe still reads the header, decoding fails.
    const bytes = fs.readFileSync(fixture('faststart.mp4'));
    let seed = 7;
    for (let i = Math.floor(bytes.length / 2), end = i + 20000; i < end; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      bytes[i] = seed & 0xff;
    }
    fs.writeFileSync(out, bytes);
  } else if (name === 'not-video.mp4') {
    fs.writeFileSync(out, 'this is not a video\n');
  } else {
    const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...RECIPES[name], out], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`Could not make fixture ${name}: ${result.stderr}`);
  }
  made.set(name, out);
  return out;
}
