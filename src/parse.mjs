// Parsers for ffprobe fields and ffmpeg filter logs. Pure functions, unit-tested on captured output.

const NUMBER = '(-?[\\d.]+|-?inf)';

function toNumber(text) {
  if (text == null) return null;
  if (/^-?inf$/i.test(text)) return text.startsWith('-') ? -Infinity : Infinity;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

// "60/1" or "30000/1001" -> frames per second; null for "0/0" or missing.
export function parseRate(rate) {
  if (typeof rate !== 'string' || rate === '') return null;
  const [numerator, denominator = '1'] = rate.split('/');
  const value = Number(numerator) / Number(denominator);
  return Number.isFinite(value) && value > 0 ? value : null;
}

// EBU R128 summary printed by the ebur128 filter when it closes.
export function parseLoudness(stderr) {
  const at = stderr.lastIndexOf('Summary:');
  if (at < 0) return null;
  const summary = stderr.slice(at);
  const get = (label, unit) => {
    const match = summary.match(new RegExp(`${label}:\\s+${NUMBER} ${unit}\\b`));
    return match ? toNumber(match[1]) : null;
  };
  return {
    integratedLufs: get('I', 'LUFS'),
    loudnessRange: get('LRA', 'LU'),
    truePeakDb: get('Peak', 'dBFS'),
  };
}

export function parseVolume(stderr) {
  const mean = stderr.match(new RegExp(`mean_volume:\\s*${NUMBER} dB`));
  const max = stderr.match(new RegExp(`max_volume:\\s*${NUMBER} dB`));
  return {
    meanVolumeDb: mean ? toNumber(mean[1]) : null,
    maxVolumeDb: max ? toNumber(max[1]) : null,
  };
}

// blackdetect: "black_start:0 black_end:2.5 black_duration:2.5"
export function parseBlack(stderr) {
  const segments = [];
  const pattern = /black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)\s+black_duration:\s*(-?[\d.]+)/g;
  for (const match of stderr.matchAll(pattern)) {
    segments.push({ start: Number(match[1]), end: Number(match[2]), duration: Number(match[3]) });
  }
  return segments;
}

// freezedetect logs start, duration and end on separate lines. A freeze that lasts until the end
// of the file has no end line, so it is closed at the file's duration.
export function parseFreeze(stderr, totalDuration = null) {
  const segments = [];
  let open = null;
  const close = (segment) => {
    if (segment.duration == null && segment.end != null) segment.duration = segment.end - segment.start;
    segments.push(segment);
  };
  for (const match of stderr.matchAll(/lavfi\.freezedetect\.freeze_(start|duration|end):\s*(-?[\d.]+)/g)) {
    const value = Number(match[2]);
    if (match[1] === 'start') {
      if (open) close(open);
      open = { start: value, end: null, duration: null };
    } else if (open && match[1] === 'duration') {
      open.duration = value;
    } else if (open && match[1] === 'end') {
      open.end = value;
      close(open);
      open = null;
    }
  }
  if (open) {
    open.end = totalDuration;
    open.duration = totalDuration == null ? null : Math.max(0, totalDuration - open.start);
    open.untilEnd = true;
    segments.push(open);
  }
  return segments;
}

// The first distinct ffmpeg error lines, without their "[h264 @ 0x...]" prefixes, for a readable
// failure message. Falls back to the last lines when nothing looks like an error.
export function errorTail(stderr, lines = 2) {
  const clean = stderr
    .split('\n')
    .map((raw) => ({
      tagged: /\[(error|fatal)\]/.test(raw),
      text: raw.replace(/^(\[[^\]]*@ 0x[0-9a-f]+\]\s*)+/i, '').replace(/^\[(fatal|error|warning|info|verbose)\]\s*/, '').trim(),
    }))
    .filter(({ text }) => text && text !== 'Conversion failed!' && !/^(Input #|Output #|Stream|Duration|Metadata|frame=|size=|video:|Press)/.test(text));
  const errors = [...new Set(clean
    .filter(({ tagged, text }) => tagged || /error|invalid|corrupt|missing|truncat|not found|failed|unsupported/i.test(text))
    .map(({ text }) => text))];
  return (errors.length ? errors.slice(0, lines) : clean.slice(-lines).map(({ text }) => text)).join(' | ');
}

// With "-loglevel level+info" every ffmpeg line carries its level. Older FFmpeg releases conceal
// corrupt H.264 and AAC data and still exit 0 under -xerror, so error-level lines count as failures too.
export function decodeErrors(stderr) {
  return stderr.split('\n').filter((line) => /\[(error|fatal)\]/.test(line));
}
