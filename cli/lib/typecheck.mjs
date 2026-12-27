// SPDX-License-Identifier: MIT
// `tsc --noEmit -p` for several projects at once, inside ps5-worker's
// application on the console. The type checker is the project's own
// TypeScript; only its disk is replaced, by packs of files in memory
// that carry the PC's paths, so messages come out as on the PC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { collectPackages, collectSources, findRoot, makePack } from './collect.mjs';
import { cacheDirFor } from './config.mjs';
import { acquireLock } from './lock.mjs';
import { describePause, readPause } from './pause.mjs';
import { ConsoleTransport, LocalTransport, runProcess } from './transport.mjs';
import { hashBytes, hashText, parseJsonc, seconds, UserError } from './util.mjs';

const CHECKER = fileURLToPath(new URL('../console/check.cjs', import.meta.url));
const SEND_AGAIN = 66;

/** The projects asked for, as `{ cwd, file, label }`. `-p` takes a folder too, as tsc does. */
export function resolveProjects(projects, cwd) {
  return projects.map((given) => {
    let file = path.resolve(cwd, given);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'tsconfig.json');
    if (!fs.existsSync(file)) throw new UserError(`no such project: ${given}`);
    return { cwd: path.dirname(file), file, label: given };
  });
}

/** `{ root?, projects, args?, threads? }` from a file; paths relative to it. */
export function loadList(file) {
  let raw;
  try {
    raw = parseJsonc(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new UserError(`${file}: ${error.message}`);
  }
  for (const key of Object.keys(raw)) if (!['root', 'projects', 'args', 'threads', 'pc', '$schema'].includes(key)) throw new UserError(`${file}: unknown setting "${key}"`);
  const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!strings(raw.projects) || raw.projects.length === 0) throw new UserError(`${file}: "projects" is a list of tsconfig files`);
  if (raw.args !== undefined && !strings(raw.args)) throw new UserError(`${file}: "args" is a list of tsc options`);
  const pc = raw.pc ?? {};
  for (const key of Object.keys(pc)) if (!['whenAway', 'command', 'threads'].includes(key)) throw new UserError(`${file} pc: unknown setting "${key}"`);
  if (pc.whenAway !== undefined && typeof pc.whenAway !== 'boolean') throw new UserError(`${file}: "pc.whenAway" is true or false`);
  if (pc.command !== undefined && !(strings(pc.command) && pc.command.length)) throw new UserError(`${file}: "pc.command" is a list: the program and its arguments`);
  return { root: path.resolve(path.dirname(file), raw.root ?? '.'), projects: raw.projects, args: raw.args ?? [], threads: raw.threads, pc };
}

function findTypescript(from, root) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const at = path.join(dir, 'node_modules', 'typescript');
    if (fs.existsSync(at)) {
      const real = fs.realpathSync(at);
      const { version } = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'));
      if (!fs.existsSync(path.join(real, 'lib', 'typescript.js'))) {
        throw new UserError(`TypeScript ${version} is a native program, which the console does not start; versions up to 6 are JavaScript`);
      }
      return { dir: real, version };
    }
    if (dir === root || path.dirname(dir) === dir) throw new UserError(`no typescript in node_modules, from ${from} up to ${root}`);
  }
}

const compress = (data) => (zlib.zstdCompressSync ? zlib.zstdCompressSync(data) : zlib.gzipSync(data, { level: 1 }));

/** Runs the checks. Returns `{ exitCode, checks: [{ label, code, output, ms }] }` in the order given. */
export async function typecheck({ projects, cwd, args = [], threads = 6, local = false, timeoutSeconds = 600, waitSeconds = 1800, color = false, width = 0, log }) {
  const paused = local ? null : readPause();
  if (paused) throw new UserError(describePause(paused), 3);
  const wanted = resolveProjects(projects, cwd);
  const root = fs.realpathSync(findRoot(wanted[0].cwd));
  for (const p of wanted) {
    p.cwd = fs.realpathSync(p.cwd);
    if (path.relative(root, p.cwd).startsWith('..')) throw new UserError(`${p.label} is outside ${root}`);
  }
  const transport = local ? new LocalTransport() : new ConsoleTransport({ nodePath: '' });
  await transport.status({ start: true, log });

  const name = `tsc-${path.basename(root).replace(/[^A-Za-z0-9._-]/g, '-')}-${hashText(root).slice(0, 8)}`;
  const cache = cacheDirFor(name);
  fs.mkdirSync(cache, { recursive: true });
  // A run on the PC takes a line of its own: it has one directory, and is heavy.
  const release = await acquireLock(path.join(path.dirname(cache), local ? 'local-tsc.lock' : 'console.lock'), { waitSeconds, log });
  try {
    if (!local && !(await transport.findApp())) {
      throw new UserError("ps5-worker's application is not open on the console; without it there is not enough memory for a type check", 3);
    }
    // Read under the lock: what waited in line checks the files as they are now.
    const started = Date.now();
    const typescript = findTypescript(wanted[0].cwd, root);
    const sources = collectSources(root);
    const dirs = [...new Set(['.', ...sources.files.filter((f) => path.posix.basename(f.rel) === 'package.json').map((f) => path.posix.dirname(f.rel))])];
    const packages = collectPackages(root, dirs, sources.wanted);
    const remote = local ? path.join(cache, 'local') : `/data/ps5-node/work/${name}`;
    const sent = path.join(cache, local ? 'local.json' : 'sent.json');
    let have = {};
    try {
      have = JSON.parse(fs.readFileSync(sent, 'utf8'));
    } catch {
      // Nothing sent yet.
    }
    const items = [];
    const item = (file, data) => {
      const it = { file: `${remote}/${file}`, hash: hashBytes(data), data };
      items.push(it);
      return it;
    };
    const packs = [
      ['sources.pack', sources],
      ['packages.pack', packages],
    ].map(([file, content]) => item(file, compress(makePack(content))));
    const checker = item('check.cjs', fs.readFileSync(CHECKER));
    const compiler = item(`typescript-${typescript.version}.js`, fs.readFileSync(path.join(typescript.dir, 'lib', 'typescript.js')));

    // The slowest first, as they were last time; new ones before all.
    const timesFile = path.join(cache, 'times.json');
    let times = {};
    try {
      times = JSON.parse(fs.readFileSync(timesFile, 'utf8'));
    } catch {
      // First run.
    }
    const key = (p) => path.relative(root, p.file);
    const order = wanted.map((_, i) => i).sort((a, b) => (times[key(wanted[b])] ?? Infinity) - (times[key(wanted[a])] ?? Infinity) || a - b);
    const job = {
      root,
      packs: packs.map(({ file, hash }) => ({ file, hash })),
      typescript: compiler.file,
      executing: path.join(typescript.dir, 'lib', 'tsc.js'),
      threads: Math.min(threads, wanted.length),
      heapMb: 4096,
      pretty: color,
      width,
      checks: order.map((i) => ({ cwd: wanted[i].cwd, args: ['--noEmit', '-p', path.basename(wanted[i].file), ...args] })),
    };
    item('job.json', Buffer.from(JSON.stringify(job)));

    const checks = wanted.map((p) => ({ label: p.label, code: null, output: '', ms: 0 }));
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-tsc-'));
    let result = null;
    let rest = '';
    try {
      const send = async (all) => {
        const list = items.filter((it) => all || have[it.file] !== it.hash);
        for (const it of list) {
          const from = path.join(temporary, path.posix.basename(it.file));
          fs.writeFileSync(from, it.data);
          await transport.upload(from, it.file);
          have[it.file] = it.hash;
        }
        fs.writeFileSync(sent, JSON.stringify(have));
        return list.reduce((sum, it) => sum + it.data.length, 0);
      };
      const once = () => {
        let pending = '';
        rest = '';
        const ended = transport.node([checker.file, `${remote}/job.json`], {
          timeoutSeconds,
          onOutput: (chunk) => {
            const lines = (pending + chunk).split('\n');
            pending = lines.pop();
            for (const line of lines) {
              if (line[0] !== '\x01') {
                rest += line + '\n';
                continue;
              }
              const said = JSON.parse(line.slice(1));
              if (said.event !== 'done') continue;
              const check = checks[order[said.check]];
              Object.assign(check, { code: said.code, output: said.output, ms: said.ms });
              times[key(wanted[order[said.check]])] = said.ms;
              log(`${check.label}: ${said.code === 0 ? 'ok' : `code ${said.code}`} (${seconds(said.ms)})`);
            }
          },
        });
        // A last line without its line break is often the one that says why.
        return ended.finally(() => (rest += pending));
      };
      const bytes = await send(false);
      log(`${sources.files.length} project files, ${packages.packages} packages; ${(bytes / 1e6).toFixed(1)} MB sent (${seconds(Date.now() - started)})`);
      result = await once();
      if (result.code === SEND_AGAIN) {
        log('the console does not have the files it had; sending all of them');
        await send(true);
        result = await once();
      }
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
    fs.writeFileSync(timesFile, JSON.stringify(times));
    const missing = checks.filter((c) => c.code === null);
    if (result.timedOut) log(`no end in ${timeoutSeconds} s; the run was stopped`);
    if (missing.length || result.code !== 0) {
      log(`the run ended with code ${result.code}, ${missing.length} of ${checks.length} projects without an answer${rest.trim() ? `:\n${transport.mask(rest.trim())}` : ''}`);
      return { exitCode: 4, checks, broke: !result.timedOut && missing.length > 0 };
    }
    // 1 and 2 are tsc's own codes for errors found; anything else is a checker that broke.
    const broken = checks.some((c) => c.code > 2);
    return { exitCode: broken ? 4 : checks.some((c) => c.code !== 0) ? 1 : 0, checks };
  } finally {
    release();
  }
}

/**
 * `typecheck`, and with `pc.whenAway` the same on this PC when the console
 * is not to be had, or the run broke there before every project had its
 * answer: by `pc.command`, the project's own way to check all of
 * it (it may keep a cache), or the listed projects a few at a time. The
 * command stands for the whole list, so it is not used for a part of it
 * (`whole` false) or with extra options for tsc. `onOutput` takes its output.
 */
export async function typecheckAnywhere({ pc = {}, whole = true, onOutput, ...options }) {
  try {
    const outcome = await typecheck(options);
    if (!outcome.broke || !pc.whenAway || options.local) return outcome;
    options.log('THE RUN BROKE ON THE CONSOLE; checking all of it on this PC instead');
  } catch (error) {
    if (!pc.whenAway || options.local || !(error instanceof UserError) || error.exitCode !== 3) throw error;
    options.log(`${error.message}; checking on this PC instead`);
  }
  if (!pc.command || !whole || options.args?.length) return typecheck({ ...options, local: true, threads: pc.threads ?? 3 });
  const result = await runProcess(pc.command[0], pc.command.slice(1), {
    cwd: options.cwd,
    timeoutMs: (options.timeoutSeconds ?? 600) * 1000,
    onOutput,
    mergeStderr: true,
    group: true,
  });
  if (result.killed) options.log(`no end in ${options.timeoutSeconds ?? 600} s; the run was stopped`);
  else if (result.code < 0) options.log(result.stderr);
  return { exitCode: result.code === 0 ? 0 : result.killed || result.code < 0 ? 4 : 1, checks: [] };
}
