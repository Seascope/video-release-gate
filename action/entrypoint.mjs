#!/usr/bin/env node
// GitHub Action entry point: turns the action's inputs (INPUT_* variables) into CLI arguments.
import fs from 'node:fs/promises';
import { main } from '../src/cli.mjs';

const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();

async function files(spec) {
  const out = [];
  for (const item of spec.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)) {
    if (/[*?[{]/.test(item) && typeof fs.glob === 'function') {
      for await (const match of fs.glob(item)) out.push(match);
    } else {
      out.push(item);
    }
  }
  return out.sort();
}

const args = [];
if (input('preset')) args.push('--preset', input('preset'));
if (input('policy')) args.push('--policy', input('policy'));
if (input('strict') === 'true') args.push('--strict');
if (input('junit')) args.push('--junit', input('junit'));
if (input('json')) args.push('--json', input('json'));
if (input('timeout')) args.push('--timeout', input('timeout'));
const list = await files(input('files'));
if (!list.length) {
  console.error(`No files matched "${input('files')}"`);
  process.exit(2);
}
args.push('--', ...list);

process.exitCode = await main(args);
