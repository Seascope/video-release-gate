import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { PRESETS, PolicyError, resolvePolicy } from './policy.mjs';
import { checkFile } from './gate.mjs';
import { ToolMissingError } from './run.mjs';
import { toText, toJson, toJunit, toMarkdown, verdict } from './report.mjs';

export const EXIT = { PASS: 0, FAIL: 1, USAGE: 2 };
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm']);

const HELP = `video-release-gate: check video files against a release policy before you publish them.

Usage:
  video-release-gate [options] FILE|DIR...

Policy:
  -p, --preset NAME     Built-in policy (see --list-presets)
  -c, --policy FILE     JSON policy file; may "extends" a preset or another file
      --strict          Treat warnings as failures

Reports (stdout is text unless --format says otherwise):
  -f, --format FORMAT   text | json | junit | markdown
      --json FILE       Also write a JSON report to FILE
      --junit FILE      Also write a JUnit XML report to FILE
      --markdown FILE   Also write a Markdown summary to FILE
  -q, --quiet           Print nothing on stdout; rely on the exit code and report files

Other:
      --timeout SEC     Limit the decode pass per file (default: 5x the file's duration, at least 120 s)
      --list-presets    Show the built-in presets
      --print-policy    Print the resolved policy as JSON and exit
  -v, --version
  -h, --help

Directories are searched recursively for .mp4, .m4v, .mov, .mkv and .webm files.
In GitHub Actions the Markdown summary is added to the job summary and "passed" is set as a step output.

Exit codes: 0 every file passed, 1 a check failed, 2 usage or environment error.
Set FFMPEG_PATH and FFPROBE_PATH to use binaries that are not on PATH.
`;

async function version() {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

async function expand(inputs) {
  const files = [];
  for (const input of inputs) {
    let stat;
    try {
      stat = await fs.stat(input);
    } catch {
      files.push(input); // reported as an unreadable file by the gate
      continue;
    }
    if (!stat.isDirectory()) {
      files.push(input);
      continue;
    }
    const found = [];
    for (const entry of await fs.readdir(input, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        found.push(path.join(entry.parentPath ?? entry.path, entry.name));
      }
    }
    files.push(...found.sort());
  }
  return files;
}

async function githubIntegration(env, markdown, passed) {
  if (env.GITHUB_STEP_SUMMARY) await fs.appendFile(env.GITHUB_STEP_SUMMARY, markdown + '\n');
  if (env.GITHUB_OUTPUT) await fs.appendFile(env.GITHUB_OUTPUT, `passed=${passed}\n`);
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        preset: { type: 'string', short: 'p' },
        policy: { type: 'string', short: 'c' },
        strict: { type: 'boolean', default: false },
        format: { type: 'string', short: 'f', default: 'text' },
        json: { type: 'string' },
        junit: { type: 'string' },
        markdown: { type: 'string' },
        quiet: { type: 'boolean', short: 'q', default: false },
        timeout: { type: 'string' },
        'list-presets': { type: 'boolean', default: false },
        'print-policy': { type: 'boolean', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    stderr.write(`${error.message}\n\n${HELP}`);
    return EXIT.USAGE;
  }
  const { values: o, positionals } = args;
  if (o.help) { stdout.write(HELP); return EXIT.PASS; }
  if (o.version) { stdout.write(`${await version()}\n`); return EXIT.PASS; }
  if (o['list-presets']) {
    for (const [name, preset] of Object.entries(PRESETS)) stdout.write(`${name.padEnd(18)} ${preset.description}\n`);
    return EXIT.PASS;
  }
  if (!['text', 'json', 'junit', 'markdown'].includes(o.format)) {
    stderr.write(`Unknown --format "${o.format}". Use text, json, junit or markdown.\n`);
    return EXIT.USAGE;
  }
  let timeoutMs;
  if (o.timeout !== undefined) {
    const seconds = Number(o.timeout);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      stderr.write('--timeout must be a positive number of seconds\n');
      return EXIT.USAGE;
    }
    timeoutMs = seconds * 1000;
  }

  let resolved;
  try {
    resolved = await resolvePolicy({ preset: o.preset, policyFile: o.policy });
  } catch (error) {
    if (error instanceof PolicyError) {
      stderr.write(`${error.message}\n`);
      return EXIT.USAGE;
    }
    throw error;
  }
  if (o['print-policy']) {
    stdout.write(JSON.stringify(resolved.policy, null, 2) + '\n');
    return EXIT.PASS;
  }

  const files = await expand(positionals);
  if (!files.length) {
    stderr.write(positionals.length ? 'No video files found in the given directories\n' : `No files given\n\n${HELP}`);
    return EXIT.USAGE;
  }

  const results = [];
  try {
    for (const file of files) results.push(await checkFile(file, resolved.policy, { timeoutMs }));
  } catch (error) {
    if (error instanceof ToolMissingError) {
      stderr.write(`${error.message}\n`);
      return EXIT.USAGE;
    }
    throw error;
  }

  const ctx = { policyName: resolved.name, policy: resolved.policy, strict: o.strict, version: await version() };
  const render = { text: toText, json: toJson, junit: toJunit, markdown: toMarkdown };
  if (!o.quiet) stdout.write(render[o.format](results, ctx));
  if (o.json) await fs.writeFile(o.json, toJson(results, ctx));
  if (o.junit) await fs.writeFile(o.junit, toJunit(results, ctx));
  const markdown = toMarkdown(results, ctx);
  if (o.markdown) await fs.writeFile(o.markdown, markdown);
  const passed = results.every((r) => verdict(r, o.strict));
  await githubIntegration(env, markdown, passed);
  return passed ? EXIT.PASS : EXIT.FAIL;
}
