import fs from 'node:fs/promises';
import path from 'node:path';

export class PolicyError extends Error {}

export const PRESETS = {
  'youtube-shorts': {
    description: 'Vertical 1080x1920 YouTube Short: H.264/HEVC + AAC stereo, 1 s to 3 min, -14 LUFS.',
    container: ['mp4'],
    duration: { min: 1, max: 180 },
    video: {
      required: true,
      codecs: ['h264', 'hevc'],
      width: 1080,
      height: 1920,
      fps: { min: 23.97, max: 60 },
      pixelFormats: ['yuv420p'],
      maxBlackSeconds: 2,
    },
    audio: {
      required: true,
      codecs: ['aac'],
      channels: 2,
      sampleRates: [44100, 48000],
      minMeanVolumeDb: -45,
      loudness: { integratedLufs: -14, toleranceLu: 2, maxTruePeakDb: -1 },
    },
    decode: true,
    warnOnly: ['audio.loudness', 'audio.truePeak'],
  },
  'youtube-landscape': {
    description: 'Landscape 1920x1080 YouTube video: H.264/HEVC + AAC stereo, -14 LUFS.',
    container: ['mp4'],
    duration: { min: 1 },
    video: {
      required: true,
      codecs: ['h264', 'hevc'],
      width: 1920,
      height: 1080,
      fps: { min: 23.97, max: 60 },
      pixelFormats: ['yuv420p'],
      maxBlackSeconds: 2,
    },
    audio: {
      required: true,
      codecs: ['aac'],
      channels: 2,
      sampleRates: [44100, 48000],
      minMeanVolumeDb: -45,
      loudness: { integratedLufs: -14, toleranceLu: 2, maxTruePeakDb: -1 },
    },
    decode: true,
    warnOnly: ['audio.loudness', 'audio.truePeak'],
  },
  'web-mp4': {
    description: 'Plays in every major browser: MP4 with H.264 yuv420p video and optional AAC audio.',
    container: ['mp4'],
    video: { required: true, codecs: ['h264'], pixelFormats: ['yuv420p'] },
    audio: { required: false, codecs: ['aac'] },
    decode: true,
  },
};

export const CHECK_IDS = [
  'file', 'probe', 'container', 'size', 'duration',
  'video.stream', 'video.codec', 'video.resolution', 'video.fps', 'video.pixelFormat',
  'audio.stream', 'audio.codec', 'audio.channels', 'audio.sampleRate',
  'decode', 'audio.silence', 'audio.loudness', 'audio.truePeak', 'video.black', 'video.frozen',
  'integrity',
];

// Allowed keys and their types. Unknown keys are refused so a typo never silently disables a check.
const SCHEMA = {
  description: 'string',
  extends: 'string',
  container: 'strings',
  maxSizeMB: 'number',
  duration: { min: 'number', max: 'number', expected: 'number', tolerance: 'number' },
  video: {
    required: 'boolean',
    codecs: 'strings',
    width: 'number',
    height: 'number',
    fps: 'fps',
    pixelFormats: 'strings',
    maxBlackSeconds: 'number',
    maxFrozenSeconds: 'number',
  },
  audio: {
    required: 'boolean',
    codecs: 'strings',
    channels: 'number',
    sampleRates: 'numbers',
    minMeanVolumeDb: 'number',
    loudness: { integratedLufs: 'number', toleranceLu: 'number', maxTruePeakDb: 'number' },
  },
  decode: 'boolean',
  warnOnly: 'checkIds',
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validate(value, schema, where) {
  if (value === null) return; // null switches a check off
  if (isObject(schema)) {
    if (!isObject(value)) throw new PolicyError(`${where} must be an object`);
    for (const [key, child] of Object.entries(value)) {
      if (!(key in schema)) throw new PolicyError(`Unknown policy key ${where ? `${where}.` : ''}${key}`);
      validate(child, schema[key], where ? `${where}.${key}` : key);
    }
    return;
  }
  const fail = (expected) => { throw new PolicyError(`${where} must be ${expected}`); };
  switch (schema) {
    case 'string': if (typeof value !== 'string') fail('a string'); break;
    case 'boolean': if (typeof value !== 'boolean') fail('true or false'); break;
    case 'number': if (typeof value !== 'number' || !Number.isFinite(value)) fail('a number'); break;
    case 'strings': if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) fail('a list of strings'); break;
    case 'numbers': if (!Array.isArray(value) || !value.every((v) => typeof v === 'number')) fail('a list of numbers'); break;
    case 'fps':
      if (typeof value === 'number') break;
      validate(value, { min: 'number', max: 'number' }, where);
      break;
    case 'checkIds':
      if (!Array.isArray(value)) fail('a list of check ids');
      for (const id of value) {
        if (!CHECK_IDS.includes(id)) throw new PolicyError(`${where} names unknown check "${id}". Known checks: ${CHECK_IDS.join(', ')}`);
      }
      break;
    default: throw new PolicyError(`Internal: unknown schema type ${schema}`);
  }
}

// Deep merge: objects merge key by key, everything else (lists, numbers, null) replaces.
export function mergePolicy(base, override) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    out[key] = isObject(value) && isObject(base[key]) ? mergePolicy(base[key], value) : value;
  }
  return out;
}

async function loadFile(file, depth) {
  if (depth > 10) throw new PolicyError('Policy "extends" chain is longer than 10 files (is it circular?)');
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    throw new PolicyError(`Cannot read policy ${file}: ${error.code ?? error.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new PolicyError(`Policy ${file} is not valid JSON: ${error.message}`);
  }
  validate(data, SCHEMA, '');
  const { extends: parent, ...own } = data;
  if (!parent) return { policy: own, name: path.basename(file) };
  const base = PRESETS[parent]
    ? structuredClone(PRESETS[parent])
    : (await loadFile(path.resolve(path.dirname(file), parent), depth + 1)).policy;
  return { policy: mergePolicy(base, own), name: `${path.basename(file)} (extends ${parent})` };
}

// --policy wins over --preset: the file's own "extends" names its base; without one, --preset does.
export async function resolvePolicy({ preset, policyFile } = {}) {
  if (preset && !PRESETS[preset]) {
    throw new PolicyError(`Unknown preset "${preset}". Presets: ${Object.keys(PRESETS).join(', ')}`);
  }
  if (!policyFile) {
    if (!preset) throw new PolicyError(`Choose a policy with --preset NAME or --policy FILE. Presets: ${Object.keys(PRESETS).join(', ')}`);
    return { name: preset, policy: structuredClone(PRESETS[preset]) };
  }
  const loaded = await loadFile(path.resolve(policyFile), 0);
  const raw = JSON.parse(await fs.readFile(path.resolve(policyFile), 'utf8'));
  if (!raw.extends && preset) {
    return { name: `${loaded.name} (on ${preset})`, policy: mergePolicy(structuredClone(PRESETS[preset]), loaded.policy) };
  }
  return loaded;
}
