# video-release-gate

[![ci](https://github.com/Seascope/video-release-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/Seascope/video-release-gate/actions/workflows/ci.yml)

Check video files against a release policy before you publish them, and fail the build when one is wrong.

```text
$ video-release-gate --preset youtube-shorts out/short.mp4
PASS  out/short.mp4  (youtube-shorts, 3.4 s)
  ✓ file               38192639 bytes, sha256 3047af662b10
  ✓ probe              ffprobe read the container
  ✓ container          mp4
  ✓ duration           57.283 s (allowed 1–180 s)
  ✓ video.stream       1 video stream(s)
  ✓ video.codec        h264
  ✓ video.resolution   1080x1920
  ✓ video.fps          60 fps (allowed 23.97–60)
  ✓ video.pixelFormat  yuv420p
  ✓ audio.stream       1 audio stream(s)
  ✓ audio.codec        aac
  ✓ audio.channels     2 channel(s)
  ✓ audio.sampleRate   48000 Hz
  ✓ decode             Every frame and audio packet decoded without errors
  ✓ audio.silence      mean volume -17 dB (minimum -45 dB)
  ✓ audio.loudness     -14 LUFS integrated (target -14 ± 2 LU)
  ✓ audio.truePeak     -1.9 dBTP true peak (maximum -1 dBTP)
  ✓ video.black        no black stretches (maximum 2 s)
  ✓ integrity          File unchanged during checks

1/1 file(s) passed, 0 warning(s)
```

- **Policy as code:** a JSON file says what a releasable video is. It can extend a built-in preset or a shared team policy, and unknown keys are refused, so a typo can't switch a check off without anyone noticing.
- **One decode pass:** ffmpeg decodes every frame and audio packet once (`-xerror`). The same pass measures black and frozen stretches, mean volume and EBU R128 loudness. A 57-second 1080x1920 60 fps Short takes 3 to 7 seconds on a 16-thread laptop, including the two SHA-256 hashes.
- **Catches what ffprobe misses:** a file with corrupt bytes in the middle still probes fine. The decode pass fails it.
- **Built for CI:** exit codes, JUnit XML for test-report tools, a JSON report, and a GitHub job summary. It ships as a CLI, a Docker image with FFmpeg included, and a GitHub Action.

No npm dependencies. Node 22+ and FFmpeg 6+.

## Why

I publish several videos a day from an automated render pipeline. Rendering is the easy part; the failures that matter are the quiet ones. An encoder setting changes and the output is 1920x1080 instead of 1080x1920. A narration track goes missing and the video is silent. A render dies halfway and leaves a file that plays for 20 seconds and then breaks. None of these show up in a thumbnail.

Every export in that pipeline went through checks like these before it was published. This project turns them into a standalone tool with a policy file, so any render or transcode pipeline can use them.

## Install

```bash
npm install --global github:Seascope/video-release-gate
```

FFmpeg must be on `PATH`, or set `FFMPEG_PATH` and `FFPROBE_PATH`.

Or use the Docker image, which includes FFmpeg:

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" ghcr.io/seascope/video-release-gate:0 --preset youtube-shorts out/short.mp4
```

## Use

```bash
video-release-gate --preset youtube-shorts out/short.mp4
video-release-gate --policy release-policy.json dist/            # directories are searched recursively
video-release-gate -p youtube-landscape --junit gate.xml --json gate.json -q dist/
video-release-gate --list-presets
video-release-gate --policy release-policy.json --print-policy  # see the merged rules
```

Exit codes: `0` every file passed, `1` a check failed, `2` usage or environment error (bad policy, FFmpeg missing).

Warnings never fail the run unless you pass `--strict`.

## Policies

| Preset | For |
|---|---|
| `youtube-shorts` | 1080x1920, H.264/HEVC + AAC stereo, 1 s to 3 min, 23.97–60 fps, -14 LUFS (warning), no black stretch over 2 s |
| `youtube-landscape` | The same for 1920x1080 |
| `web-mp4` | Plays in every major browser: MP4, H.264 yuv420p, optional AAC |

A policy file extends a preset (or another policy file, by relative path) and changes only what differs. `null` switches a check off.

```json
{
  "extends": "youtube-shorts",
  "duration": { "min": 15, "max": 60 },
  "maxSizeMB": 200,
  "video": { "fps": 60, "maxFrozenSeconds": 3, "maxBlackSeconds": null },
  "warnOnly": ["audio.truePeak"]
}
```

| Key | Meaning |
|---|---|
| `container` | Allowed containers: `mp4`, `mov`, `mkv`, `webm`, … (MP4 and QuickTime are told apart by brand) |
| `maxSizeMB` | Largest file size, in MB (1 MB = 1,000,000 bytes) |
| `duration` | `{ "min", "max" }` in seconds, or `{ "expected", "tolerance" }` |
| `video.required` | Exactly one video stream (cover art is ignored) |
| `video.codecs`, `video.pixelFormats` | Allowed codec and pixel-format names, as ffprobe reports them |
| `video.width`, `video.height` | Exact frame size |
| `video.fps` | A number (± 0.01) or `{ "min", "max" }` |
| `video.maxBlackSeconds` | Longest allowed black stretch (`blackdetect`, 10% pixel threshold) |
| `video.maxFrozenSeconds` | Longest allowed frozen stretch (`freezedetect`, -60 dB). Off in presets: slideshows freeze on purpose |
| `audio.required` | Exactly one audio stream |
| `audio.codecs`, `audio.channels`, `audio.sampleRates` | Audio format |
| `audio.minMeanVolumeDb` | Fails a silent or near-silent track (`volumedetect`) |
| `audio.loudness` | `{ "integratedLufs", "toleranceLu", "maxTruePeakDb" }`, measured to EBU R128 |
| `decode` | Decode the whole file and fail on the first error (default `true`) |
| `warnOnly` | Check ids that warn instead of fail |

Check ids: `file`, `probe`, `container`, `size`, `duration`, `video.stream`, `video.codec`, `video.resolution`, `video.fps`, `video.pixelFormat`, `audio.stream`, `audio.codec`, `audio.channels`, `audio.sampleRate`, `decode`, `audio.silence`, `audio.loudness`, `audio.truePeak`, `video.black`, `video.frozen`, `integrity`.

When a file fails to decode, the checks that depend on the decode pass are reported as `skip`, not as passes. `integrity` hashes the file (SHA-256) before and after the checks and fails if it changed during them, for example because a render was still writing it.

## GitHub Action

```yaml
- name: Release gate
  id: gate
  uses: Seascope/video-release-gate@v0
  with:
    files: dist            # files, directories or globs; newline- or comma-separated
    preset: youtube-shorts # or policy: release-policy.json
    junit: video-gate.junit.xml
```

The action adds a pass/fail table to the job summary and sets the `passed` output. It runs in the project's Docker image, so the runner needs no FFmpeg. Docker actions run on Linux runners only. See [examples/github-workflow.yml](examples/github-workflow.yml).

## Library

```js
import { resolvePolicy, checkFile } from 'video-release-gate';

const { policy } = await resolvePolicy({ preset: 'youtube-shorts' });
const result = await checkFile('out/short.mp4', policy);
if (!result.passed) console.log(result.checks.filter((c) => c.status === 'fail'));
```

Each result carries `sha256`, `media` (container, duration, codecs, size, fps), `measurements` (volume, loudness, black and frozen stretches) and `checks`.

## Development

```bash
npm test
```

The tests generate their sample videos with FFmpeg's test sources, so the repository holds no media. CI runs the tests on Node 22, 24 and 26 with Ubuntu's FFmpeg 6.1, builds the Docker image and checks it on a good and a bad file, and runs the action against a release folder and a silent file. Pushing a `v*.*.*` tag publishes a multi-arch (amd64, arm64) image to GHCR, with provenance and an SBOM.

## License

MIT
