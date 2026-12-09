import { spawn } from 'node:child_process';

export class ToolMissingError extends Error {}

// Runs a command without a shell. Resolves with its exit status and output; never rejects on a
// non-zero exit, so callers decide what a failure means. Keeps only the tail of stderr.
export function run(cmd, args, { timeoutMs = 0, maxStderrBytes = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    const stdout = [];
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > maxStderrBytes) stderr = stderr.slice(-maxStderrBytes);
    });
    const timer = timeoutMs > 0
      ? setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs)
      : null;
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      if (error.code === 'ENOENT') {
        reject(new ToolMissingError(`${cmd} was not found. Install FFmpeg, or set FFMPEG_PATH and FFPROBE_PATH.`));
      } else {
        reject(error);
      }
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code, signal, timedOut, stdout: Buffer.concat(stdout).toString('utf8'), stderr });
    });
  });
}
