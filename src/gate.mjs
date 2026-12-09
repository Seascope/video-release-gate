import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, ToolMissingError } from './run.mjs';
import { parseRate, parseLoudness, parseVolume, parseBlack, parseFreeze, errorTail, decodeErrors } from './parse.mjs';

export function tools(env = process.env) {
  return { ffmpeg: env.FFMPEG_PATH || 'ffmpeg', ffprobe: env.FFPROBE_PATH || 'ffprobe' };
}

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const round = (value, places = 3) => (Number.isFinite(value) ? Number(value.toFixed(places)) : value);

// MP4 and MOV share a demuxer, as do MKV and WebM; tell them apart by brand and extension.
export function containerOf(format, file) {
  const names = String(format?.format_name ?? '').split(',');
  const ext = path.extname(file).toLowerCase();
  if (names.includes('mp4') || names.includes('mov')) {
    const brand = String(format?.tags?.major_brand ?? '').trim();
    return brand === 'qt' || (!brand && ext === '.mov') ? 'mov' : 'mp4';
  }
  if (names.includes('matroska') || names.includes('webm')) return ext === '.webm' ? 'webm' : 'mkv';
  return names[0] || 'unknown';
}

async function probe(file, ffprobe) {
  const result = await run(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeoutMs: 60_000 });
  if (result.code !== 0) throw new Error(errorTail(result.stderr) || `ffprobe exited with ${result.code}`);
  const data = JSON.parse(result.stdout);
  if (!data.format) throw new Error('ffprobe found no container');
  return data;
}

// One decode pass over the whole file: -xerror stops on the first decoding error, and the same
// pass measures black and frozen stretches, mean volume and EBU R128 loudness.
async function analyse(file, { video, audio, policy, ffmpeg, timeoutMs }) {
  const graph = [];
  const maps = [];
  const watchBlack = video && policy.video?.maxBlackSeconds != null;
  const watchFreeze = video && policy.video?.maxFrozenSeconds != null;
  if (video) {
    const chain = [];
    if (watchBlack) chain.push('blackdetect=d=0.1:pix_th=0.10');
    if (watchFreeze) chain.push('freezedetect=n=-60dB:d=0.5');
    graph.push(`[0:${video.index}]${chain.length ? chain.join(',') : 'null'}[v]`);
    maps.push('-map', '[v]');
  }
  if (audio) {
    // framelog=verbose keeps per-frame readings below the default log level; the summary still prints.
    graph.push(`[0:${audio.index}]volumedetect,ebur128=peak=true:framelog=verbose[a]`);
    maps.push('-map', '[a]');
  }
  if (!graph.length) return null;
  const args = ['-nostdin', '-hide_banner', '-nostats', '-loglevel', 'level+info', '-xerror', '-i', file, '-filter_complex', graph.join(';'), ...maps, '-f', 'null', '-'];
  const result = await run(ffmpeg, args, { timeoutMs });
  return { ...result, watchBlack, watchFreeze };
}

export async function checkFile(file, policy, options = {}) {
  const { ffmpeg, ffprobe } = { ...tools(), ...options.tools };
  const started = Date.now();
  const warnOnly = new Set(policy.warnOnly ?? []);
  const checks = [];
  const result = { file, passed: false, sha256: null, bytes: null, media: null, measurements: {}, checks, elapsedMs: 0 };

  const add = (id, status, message, extra = {}) => checks.push({ id, status, message, ...extra });
  const judge = (id, ok, message, expected, actual) =>
    add(id, ok ? 'pass' : warnOnly.has(id) ? 'warn' : 'fail', message, { expected, actual });
  const finish = () => {
    result.passed = !checks.some((check) => check.status === 'fail');
    result.elapsedMs = Date.now() - started;
    return result;
  };

  let stat;
  try {
    stat = await fs.stat(file);
  } catch (error) {
    add('file', 'fail', `Cannot read file: ${error.code ?? error.message}`);
    return finish();
  }
  if (!stat.isFile()) {
    add('file', 'fail', 'Not a regular file');
    return finish();
  }
  result.bytes = stat.size;
  result.sha256 = await sha256(file);
  add('file', 'pass', `${stat.size} bytes, sha256 ${result.sha256.slice(0, 12)}`);

  let info;
  try {
    info = await probe(file, ffprobe);
    add('probe', 'pass', 'ffprobe read the container');
  } catch (error) {
    if (error instanceof ToolMissingError) throw error;
    add('probe', 'fail', `Not a readable media file: ${error.message}`);
    return finish();
  }

  const format = info.format;
  const duration = Number(format.duration);
  const videos = info.streams.filter((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audios = info.streams.filter((s) => s.codec_type === 'audio');
  const video = videos[0] ?? null;
  const audio = audios[0] ?? null;
  const container = containerOf(format, file);
  const fps = video ? parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate) : null;
  result.media = {
    container,
    durationSeconds: round(duration),
    bitRate: format.bit_rate ? Number(format.bit_rate) : null,
    video: video && { codec: video.codec_name, width: video.width, height: video.height, fps: round(fps), pixelFormat: video.pix_fmt },
    audio: audio && { codec: audio.codec_name, channels: audio.channels, sampleRate: Number(audio.sample_rate) },
  };

  if (policy.container != null) {
    judge('container', policy.container.includes(container), container, policy.container, container);
  }
  if (policy.maxSizeMB != null) {
    const mb = stat.size / 1e6;
    judge('size', mb <= policy.maxSizeMB, `${round(mb, 1)} MB (limit ${policy.maxSizeMB} MB)`, policy.maxSizeMB, round(mb, 1));
  }
  const d = policy.duration;
  if (d != null) {
    if (!Number.isFinite(duration)) {
      judge('duration', false, 'Duration unknown', d, null);
    } else if (d.expected != null) {
      const tolerance = d.tolerance ?? 0.2;
      judge('duration', Math.abs(duration - d.expected) <= tolerance, `${round(duration)} s (expected ${d.expected} ± ${tolerance} s)`, d, round(duration));
    } else {
      const ok = (d.min == null || duration >= d.min) && (d.max == null || duration <= d.max);
      const range = `${d.min ?? 0}–${d.max ?? '∞'} s`;
      judge('duration', ok, `${round(duration)} s (allowed ${range})`, d, round(duration));
    }
  }

  const v = policy.video;
  if (v?.required) {
    judge('video.stream', videos.length === 1, `${videos.length} video stream(s)`, 1, videos.length);
  }
  if (video && v) {
    if (v.codecs != null) judge('video.codec', v.codecs.includes(video.codec_name), video.codec_name, v.codecs, video.codec_name);
    if (v.width != null || v.height != null) {
      const ok = (v.width == null || video.width === v.width) && (v.height == null || video.height === v.height);
      judge('video.resolution', ok, `${video.width}x${video.height}${ok ? '' : ` (expected ${v.width ?? 'any'}x${v.height ?? 'any'})`}`,
        { width: v.width, height: v.height }, { width: video.width, height: video.height });
    }
    if (v.fps != null) {
      const ok = fps != null && (typeof v.fps === 'number'
        ? Math.abs(fps - v.fps) < 0.01
        : (v.fps.min == null || fps >= v.fps.min) && (v.fps.max == null || fps <= v.fps.max));
      const want = typeof v.fps === 'number' ? `${v.fps}` : `${v.fps.min ?? 0}–${v.fps.max ?? '∞'}`;
      judge('video.fps', ok, `${round(fps, 3)} fps (allowed ${want})`, v.fps, round(fps, 3));
    }
    if (v.pixelFormats != null) judge('video.pixelFormat', v.pixelFormats.includes(video.pix_fmt), video.pix_fmt, v.pixelFormats, video.pix_fmt);
  }

  const a = policy.audio;
  if (a?.required) {
    judge('audio.stream', audios.length === 1, `${audios.length} audio stream(s)`, 1, audios.length);
  }
  if (audio && a) {
    if (a.codecs != null) judge('audio.codec', a.codecs.includes(audio.codec_name), audio.codec_name, a.codecs, audio.codec_name);
    if (a.channels != null) judge('audio.channels', audio.channels === a.channels, `${audio.channels} channel(s)`, a.channels, audio.channels);
    if (a.sampleRates != null) {
      const rate = Number(audio.sample_rate);
      judge('audio.sampleRate', a.sampleRates.includes(rate), `${rate} Hz`, a.sampleRates, rate);
    }
  }

  const needsPass = policy.decode !== false || (audio && (a?.minMeanVolumeDb != null || a?.loudness != null))
    || (video && (v?.maxBlackSeconds != null || v?.maxFrozenSeconds != null));
  if (needsPass) {
    const timeoutMs = options.timeoutMs ?? Math.max(120_000, (Number.isFinite(duration) ? duration : 600) * 5_000);
    const pass = await analyse(file, { video, audio, policy, ffmpeg, timeoutMs });
    const errors = pass ? decodeErrors(pass.stderr) : [];
    const decoded = pass && pass.code === 0 && !pass.timedOut && errors.length === 0;
    if (policy.decode !== false) {
      const reason = !pass ? 'no audio or video stream to decode'
        : pass.timedOut ? `decode timed out after ${Math.round(timeoutMs / 1000)} s`
          : errorTail(errors.length ? errors.join('\n') : pass.stderr) || `ffmpeg exited with ${pass.code}`;
      judge('decode', decoded, decoded ? 'Every frame and audio packet decoded without errors' : `Decode failed: ${reason}`, true, decoded);
    }
    const skip = (id, why) => add(id, 'skip', why);
    const skipped = decoded ? null : 'Skipped: the file did not decode completely';

    if (audio && a) {
      const volume = pass ? parseVolume(pass.stderr) : {};
      const loud = pass ? parseLoudness(pass.stderr) : null;
      Object.assign(result.measurements, volume, loud ?? {});
      if (a.minMeanVolumeDb != null) {
        if (skipped) skip('audio.silence', skipped);
        else judge('audio.silence', volume.meanVolumeDb != null && volume.meanVolumeDb >= a.minMeanVolumeDb,
          `mean volume ${volume.meanVolumeDb} dB (minimum ${a.minMeanVolumeDb} dB)`, a.minMeanVolumeDb, volume.meanVolumeDb);
      }
      const L = a.loudness;
      if (L?.integratedLufs != null) {
        if (skipped) skip('audio.loudness', skipped);
        else {
          const tolerance = L.toleranceLu ?? 1;
          const measured = loud?.integratedLufs;
          judge('audio.loudness', Number.isFinite(measured) && Math.abs(measured - L.integratedLufs) <= tolerance,
            `${measured} LUFS integrated (target ${L.integratedLufs} ± ${tolerance} LU)`, L.integratedLufs, measured);
        }
      }
      if (L?.maxTruePeakDb != null) {
        if (skipped) skip('audio.truePeak', skipped);
        else {
          const measured = loud?.truePeakDb;
          judge('audio.truePeak', measured != null && measured <= L.maxTruePeakDb,
            `${measured} dBTP true peak (maximum ${L.maxTruePeakDb} dBTP)`, L.maxTruePeakDb, measured);
        }
      }
    }
    if (video && v) {
      if (pass?.watchBlack) {
        const segments = parseBlack(pass.stderr);
        result.measurements.blackSegments = segments.slice(0, 20);
        const longest = segments.reduce((max, s) => Math.max(max, s.duration), 0);
        if (skipped) skip('video.black', skipped);
        else {
          const worst = segments.find((s) => s.duration === longest);
          judge('video.black', longest <= v.maxBlackSeconds,
            longest ? `longest black stretch ${round(longest, 2)} s at ${round(worst.start, 2)} s (maximum ${v.maxBlackSeconds} s)` : `no black stretches (maximum ${v.maxBlackSeconds} s)`,
            v.maxBlackSeconds, round(longest, 2));
        }
      }
      if (pass?.watchFreeze) {
        const segments = parseFreeze(pass.stderr, Number.isFinite(duration) ? duration : null);
        result.measurements.frozenSegments = segments.slice(0, 20);
        const longest = segments.reduce((max, s) => Math.max(max, s.duration ?? 0), 0);
        if (skipped) skip('video.frozen', skipped);
        else {
          const worst = segments.find((s) => (s.duration ?? 0) === longest);
          judge('video.frozen', longest <= v.maxFrozenSeconds,
            longest ? `longest frozen stretch ${round(longest, 2)} s at ${round(worst.start, 2)} s (maximum ${v.maxFrozenSeconds} s)` : `no frozen stretches (maximum ${v.maxFrozenSeconds} s)`,
            v.maxFrozenSeconds, round(longest, 2));
        }
      }
    }
  }

  const after = await sha256(file);
  judge('integrity', after === result.sha256, after === result.sha256 ? 'File unchanged during checks' : 'File changed while it was being checked', result.sha256, after);
  return finish();
}
