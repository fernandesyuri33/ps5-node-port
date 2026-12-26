// SPDX-License-Identifier: MIT
// How files and commands reach the place where the tests run: the
// console through ps5-worker's client, or a directory on this PC that
// stands in for it (`--local`, and the tool's own tests).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { App } from './app.mjs';
import { cacheDirFor } from './config.mjs';
import { KNOCK_MS, knock, startDaemon } from './reach.mjs';
import { replaceAll, UserError } from './util.mjs';

const UNAVAILABLE = 3;
const DAEMON_PORT = Number(process.env.PS5D_PORT) || 9078;

/**
 * Runs a program with a time limit; collects or streams its output. With
 * `group`, the programs it starts end with it, also when this process
 * exits. The promise has a `stop()`.
 */
export function runProcess(command, args, { timeoutMs, onOutput, env, cwd, mergeStderr = false, group = false } = {}) {
  let kill = () => {};
  const promise = new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: group });
    kill = () => {
      try {
        if (group && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    };
    if (group) {
      process.once('exit', kill);
      child.on('close', () => process.removeListener('exit', kill));
    }
    let stdout = '';
    let stderr = '';
    let killed = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          killed = true;
          kill();
        }, timeoutMs)
      : null;
    child.stdout.on('data', (chunk) => {
      if (onOutput) onOutput(chunk);
      else stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (mergeStderr && onOutput) onOutput(chunk);
      else stderr += chunk;
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(error.message), killed });
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, signal, stdout, stderr, killed });
    });
  });
  promise.stop = () => kill();
  return promise;
}

/** Reads NAME=value lines; enough for the one setting looked up here. */
function readEnvFile(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return values;
}

/**
 * The console, through `daemon/ps5ctl.py` of a ps5-worker checkout. The
 * client finds the console's address by itself (PS5_HOST, or `.env` of
 * the checkout); this class reads it only to keep it out of what the
 * tool prints.
 */
export class ConsoleTransport {
  constructor({ nodePath }) {
    const worker = process.env.PS5_WORKER;
    if (!worker) {
      throw new UserError(
        'PS5_WORKER is not set: it names a checkout of ps5-worker, whose client talks to the console',
        UNAVAILABLE,
      );
    }
    this.client = path.join(worker, 'daemon', 'ps5ctl.py');
    if (!fs.existsSync(this.client)) throw new UserError(`PS5_WORKER has no daemon/ps5ctl.py: ${worker}`, UNAVAILABLE);
    this.nodePath = nodePath;
    this.kind = 'console';
    this.address = process.env.PS5_HOST || readEnvFile(path.join(worker, '.env')).PS5_HOST || '';
  }

  /**
   * Looks for ps5-worker's application on the console and, when it is
   * open, sends the Node runs there from now on. PS5_APP=0 leaves it out.
   */
  async findApp() {
    if (process.env.PS5_APP === '0') return false;
    const app = new App({
      host: this.address,
      port: Number(process.env.PS5_APP_PORT) || undefined,
      stamp: path.join(path.dirname(cacheDirFor('x')), 'app-job-ended'),
    });
    this.app = (await app.open()) ? app : null;
    return this.app !== null;
  }

  /** Text safe to print: the console's address replaced. */
  mask(text) {
    return replaceAll(String(text), this.address, '<console>');
  }

  async client_(args, { onStart, ...options }) {
    const running = runProcess('python3', [this.client, ...args], options);
    onStart?.(running.stop);
    const result = await running;
    result.stderr = this.mask(result.stderr);
    return result;
  }

  /**
   * The daemon's status, or a UserError with exit code 3. A console that
   * is off is known in a moment. With `start`, a daemon that is only
   * missing is started first (PS5_AUTO_DEPLOY=0 leaves that out).
   */
  async status({ start = false, log = () => {} } = {}) {
    if (this.address) {
      const port = DAEMON_PORT;
      let answer = await knock(this.address, port);
      if (answer === 'refused' && start && process.env.PS5_AUTO_DEPLOY !== '0') {
        const started = await startDaemon({
          host: this.address,
          port,
          loaderPort: Number(process.env.PS5_PORT) || 9021,
          elf: process.env.PS5D_ELF || path.join(path.dirname(this.client), 'daemon.elf'),
          lockFile: path.join(path.dirname(cacheDirFor('x')), 'daemon-start.lock'),
          log,
        });
        if (started) answer = 'open';
      }
      if (answer !== 'open') {
        throw new UserError(
          answer === 'refused'
            ? 'the console is off, in rest mode, or not unlocked (nothing listens on it)'
            : `the console is off or not on the network (no reply in ${KNOCK_MS / 1000} s)`,
          UNAVAILABLE,
        );
      }
    }
    const result = await this.client_(['status'], { timeoutMs: 20000 });
    if (result.code !== 0) {
      throw new UserError(
        'the console does not answer' + (result.killed ? ' (no reply in 20 s)' : `: ${result.stderr.trim().split('\n').pop()}`),
        UNAVAILABLE,
      );
    }
    try {
      return JSON.parse(result.stdout);
    } catch {
      return {};
    }
  }

  async upload(local, remote) {
    const size = fs.statSync(local).size;
    const result = await this.client_(['upload', local, remote], { timeoutMs: 60000 + (size / (1 << 20)) * 4000 });
    if (result.code === 0) return;
    await this.status(); // A console that went away meanwhile is code 3.
    throw new UserError(`upload of ${path.basename(local)} failed: ${result.stderr.trim()}`, 4);
  }

  /** Returns false when the file is not there. */
  async download(remote, local) {
    const result = await this.client_(['download', remote, local], { timeoutMs: 120000 });
    if (result.killed) throw new UserError(`download of ${remote} got no reply in 120 s`, UNAVAILABLE);
    if (result.code === 2) throw new UserError(`download failed: ${result.stderr.trim()}`, UNAVAILABLE);
    return result.code === 0;
  }

  /**
   * Runs Node on the console. `cwd` and `env` travel as the port's own
   * `--ps5-cwd` and `--ps5-env` arguments: a job there starts with
   * neither. Returns `{ code, timedOut }`. `onStart` is given a function
   * that ends the run: the client goes away, and the daemon then ends the
   * job it was running for it.
   */
  async node(args, { cwd, env = {}, timeoutSeconds, onOutput, onStart }) {
    const all = [];
    if (cwd) all.push(`--ps5-cwd=${cwd}`);
    for (const [name, value] of Object.entries(env)) all.push(`--ps5-env=${name}=${value}`);
    all.push(...args);
    for (const a of all) if (a.includes('\n')) throw new UserError('an argument cannot contain a line break');
    if (this.app) return this.app.run(all, { timeoutSeconds, onOutput, onStart });
    // Arguments go in a file: there can be many, and none can hold a line break.
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-vitest-')), 'args');
    fs.writeFileSync(file, all.map((a) => a + '\n').join(''));
    try {
      const result = await this.client_(
        ['run', this.nodePath, '--timeout', String(timeoutSeconds), '--args-file', file],
        { timeoutMs: (timeoutSeconds + 60) * 1000, onOutput, onStart },
      );
      if (result.code === 2 && /ps5ctl:/.test(result.stderr)) {
        throw new UserError(`lost the console during the run: ${result.stderr.trim()}`, UNAVAILABLE);
      }
      if (result.code === 1 && /daemon error/.test(result.stderr)) {
        throw new UserError(
          `the console refused the run: ${result.stderr.trim()} (is the Node binary at ${this.nodePath}?)`,
          UNAVAILABLE,
        );
      }
      return { code: result.code, timedOut: result.killed || result.code === 124, note: result.stderr.trim() };
    } finally {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  }
}

/**
 * A directory on this PC in place of the console: the same files, the
 * same commands, this PC's Node with the bundler's WebAssembly build
 * forced. Tells a failure of the console from a failure of the setup.
 */
export class LocalTransport {
  constructor() {
    this.kind = 'local';
  }

  mask(text) {
    return String(text);
  }

  async findApp() {
    return false;
  }

  async status() {
    return { local: true };
  }

  async upload(local, remote) {
    fs.mkdirSync(path.dirname(remote), { recursive: true });
    fs.copyFileSync(local, remote);
  }

  async download(remote, local) {
    if (!fs.existsSync(remote)) return false;
    fs.copyFileSync(remote, local);
    return true;
  }

  async node(args, { cwd, env = {}, timeoutSeconds, onOutput, onStart }) {
    const running = runProcess(process.execPath, args, {
      cwd,
      env: { ...process.env, ...env, NAPI_RS_FORCE_WASI: '1' },
      timeoutMs: timeoutSeconds * 1000,
      onOutput,
      mergeStderr: true,
    });
    onStart?.(running.stop);
    const result = await running;
    return { code: result.code, timedOut: result.killed, note: result.stderr.trim() };
  }
}
