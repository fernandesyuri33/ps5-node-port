// SPDX-License-Identifier: MIT
// The whole job: read the project, prepare its dependencies, bring the
// console up to date, run vitest there, bring the results back.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDirFor, collectAliases, generateVitestConfig } from './config.mjs';
import { BUNDLER_ENV, collectDependencies, prepareDependencies, toolVersions } from './deps.mjs';
import { hashFiles, listFiles } from './files.mjs';
import { acquireLock } from './lock.mjs';
import { describePause, readPause } from './pause.mjs';
import { countResults, escapeGlob, fileState, matchFiles, mergeResults, passesFilters, RETRY_LIMIT, splitArgs, startOnPc } from './pc.mjs';
import { STATE_DIR, sync } from './sync.mjs';
import { ConsoleTransport, LocalTransport } from './transport.mjs';
import { Watch } from './watch.mjs';
import { hashBytes, hashText, replaceAll, seconds, UserError } from './util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Scripts that run where the tests run, by their name under .ps5-vitest/. */
const CONSOLE_SCRIPTS = {
  'beat.cjs': path.join(HERE, '../console/beat.cjs'),
  'progress-reporter.mjs': path.join(HERE, '../console/progress-reporter.mjs'),
  'apply.cjs': path.join(HERE, '../console/apply.cjs'),
  'unpack.cjs': path.join(HERE, '../../tools/unpack.js'),
  'start.cjs': path.join(HERE, '../console/start.cjs'),
  'tmpdir-preload.cjs': path.join(HERE, '../console/tmpdir-preload.cjs'),
};
const CONFIG_NAMES = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `vitest.config.${ext}`);

/**
 * Everything that can be worked out on the PC alone: the files, the
 * aliases, the dependencies, the vitest config for the console.
 */
export function plan(config, { local, log }) {
  const cacheDir = cacheDirFor(config.name);
  fs.mkdirSync(cacheDir, { recursive: true });
  const remoteRoot = local ? path.join(cacheDir, 'local-root') : `${config.console.workDir}/${config.name}`;
  const vitestRoot = config.vitest.root;
  const inRoot = (rel) => (vitestRoot === '.' ? rel : `${vitestRoot}/${rel}`);

  // The project's own vitest config is used as it is when nothing in
  // ps5-vitest.config.json asks for a generated one.
  const wantsGenerated =
    config.vitest.aliasesFrom || Object.keys(config.vitest.aliases).length || Object.keys(config.vitest.test).length;
  let projectConfig = config.vitest.config;
  if (!projectConfig && !wantsGenerated) {
    projectConfig = CONFIG_NAMES.map(inRoot).find((rel) => fs.existsSync(path.join(config.root, rel))) ?? null;
  }
  if (projectConfig && !fs.existsSync(path.join(config.root, projectConfig))) {
    throw new UserError(`"vitest.config" not found: ${path.join(config.root, projectConfig)}`);
  }

  const include = [...config.files];
  if (projectConfig) include.push(projectConfig);
  const { files, skippedLinks } = listFiles(config.root, include, config.exclude, { applyDefaults: config.defaultExclude });
  if (files.length === 0) throw new UserError('"files" matches no file');
  if (skippedLinks.length) {
    log(`left out ${skippedLinks.length} symbolic links to directories (the console's disk has none): ${skippedLinks.slice(0, 3).join(', ')}`);
  }

  // Settings of tools that take no part in a test run are not read for
  // imports; with a generated vitest config, neither are the project's
  // own vite and vitest configs. The files still go.
  const toolConfigs = /(^|\/)(eslint\.config|\.eslintrc|prettier\.config|\.prettierrc|jest\.config|webpack\.config|rollup\.config|tsup\.config)\.[^/]+$/;
  const viteConfigs = /(^|\/)(vite|vitest)\.(config|workspace)\.[^/]+$/;
  const scan = (rel) => !toolConfigs.test(rel) && (projectConfig ? true : !viteConfigs.test(rel));

  const aliases = projectConfig ? [] : collectAliases(config);
  const aliasTests = aliases.map((a) => new RegExp(a.find));
  const tools = toolVersions(path.join(config.root, vitestRoot));
  const collected = collectDependencies({
    files,
    root: path.join(config.root, vitestRoot),
    isAlias: (specifier) => aliasTests.some((test) => test.test(specifier)),
    scan,
    add: [
      ...config.dependencies.add,
      ...(['jsdom', 'happy-dom'].includes(config.vitest.test.environment) ? [config.vitest.test.environment] : []),
    ],
    skip: [...config.dependencies.skip, 'vitest', 'vite', 'rolldown'],
  });

  const want = {};
  const sources = {};
  for (const [rel, hash] of Object.entries(hashFiles(files))) want[rel] = hash;
  for (const file of files) sources[file.rel] = { abs: file.abs };
  const first = [];
  for (const [name, abs] of Object.entries(CONSOLE_SCRIPTS)) {
    const rel = `${STATE_DIR}/${name}`;
    want[rel] = hashBytes(fs.readFileSync(abs));
    sources[rel] = { abs };
    first.push(rel);
  }
  let vitestConfig;
  if (projectConfig) {
    vitestConfig = `${remoteRoot}/${projectConfig}`;
  } else {
    const text = generateVitestConfig({ base: remoteRoot, vitestRoot, aliases, test: config.vitest.test });
    const rel = `${STATE_DIR}/vitest.config.mjs`;
    want[rel] = hashText(text);
    sources[rel] = { data: Buffer.from(text) };
    first.push(rel);
    vitestConfig = `${remoteRoot}/${rel}`;
  }

  const pc = matchFiles(files.map((f) => f.rel), config.pc.files);
  return { cacheDir, remoteRoot, vitestRoot, projectConfig, vitestConfig, files, tools, collected, want, sources, first, pc };
}

/** Adds the prepared node_modules to what the console must hold. */
export function addDependencies(planned, config, { log }) {
  const prepared = prepareDependencies({
    cacheDir: planned.cacheDir,
    dependencies: planned.collected.dependencies,
    tools: planned.tools,
    keepTypes: config.dependencies.keepTypes,
    log,
  });
  for (const [rel, hash] of Object.entries(prepared.manifest)) {
    if (planned.want[rel]) continue; // the project sends its own file at this path
    planned.want[rel] = hash;
    planned.sources[rel] = { abs: path.join(prepared.dir, rel) };
  }
  return prepared;
}

export function warnings(planned) {
  const lines = [];
  const { notInstalled, workspace, conflicts } = planned.collected;
  if (workspace.length) {
    lines.push(
      `imported but not sent as packages, because they are folders of the project linked into node_modules: ${workspace.join(', ')}. ` +
        'Add their folders to "files" and an alias for each ("vitest.aliases" or "vitest.aliasesFrom").',
    );
  }
  if (notInstalled.length) {
    lines.push(`imported but not found in node_modules, left out: ${notInstalled.join(', ')}`);
  }
  for (const pattern of planned.pc.unused) lines.push(`"pc.files" pattern matches no file: ${pattern}`);
  for (const conflict of conflicts) lines.push(`more than one version in the project, one is sent: ${conflict}`);
  return lines;
}

/** Passes output on with the remote directory shown as the local one. */
function rewriter(transport, remoteRoot, localRoot, write) {
  let pending = '';
  // The results file is brought back and named at the end; vitest's own
  // line about it names a path on the console.
  const fix = (text) =>
    replaceAll(transport.mask(text), remoteRoot, localRoot).replace(/^JSON report written to .*\n/gm, '');
  return {
    push(chunk) {
      pending += chunk;
      const cut = pending.lastIndexOf('\n');
      if (cut < 0) return;
      write(fix(pending.slice(0, cut + 1)));
      pending = pending.slice(cut + 1);
    },
    end() {
      if (pending) write(fix(pending));
      pending = '';
    },
  };
}

function has(args, flag) {
  return args.some((a) => a === flag || a.startsWith(flag + '=') || a.startsWith(flag + '.'));
}

/**
 * Nanoseconds per read of memory in random order. It tells the console's
 * two states apart (about 160 and 580) in under a second.
 */
const MEMORY_PROBE =
  'const n=1<<24,a=new Int32Array(n).fill(12345);let i=0;' +
  'const go=(c)=>{for(let k=0;k<c;k++)i=(Math.imul(i,1103515245)+a[i])&(n-1)};' +
  'go(50000);const t=process.hrtime.bigint();go(300000);Math.round(Number(process.hrtime.bigint()-t)/300000)';

export async function requireFast(transport, limit, log) {
  let output = '';
  const result = await transport.node(['-p', MEMORY_PROBE], { timeoutSeconds: 30, onOutput: (chunk) => (output += chunk) });
  const ns = Number.parseInt(output, 10);
  if (result.code !== 0 || !(ns > 0)) throw new UserError(`could not measure the console's speed: ${result.note || 'no answer'}`, 3);
  if (ns > limit) {
    throw new UserError(`the console is in its slow state (${ns} ns per memory read, limit ${limit}): open an application on it and leave it behind the home screen, or run on the PC`, 3);
  }
  log(`the console is in its fast state (${ns} ns per memory read)`);
}

/** Milliseconds between two reports of the run on how it is doing. */
const BEAT_MS = 5000;

/**
 * One run of vitest under the watch: like `transport.node`, but a run
 * that makes no progress for `stallSeconds` is ended. Then `stalled` in
 * the result holds what is known about it, as lines of text.
 */
export async function watchedNode(transport, args, { stallSeconds, checkMs = 1000, onOutput, ...options }) {
  const watch = new Watch({ stallSeconds, write: onOutput });
  let stop = null;
  let stalled = null;
  const timer = setInterval(() => {
    if (stalled || !stop || !watch.stalled()) return;
    stalled = { seconds: Math.round((Date.now() - watch.movedAt) / 1000), lines: watch.describe(), beats: watch.beats };
    stop();
  }, checkMs);
  try {
    const result = await transport.node(args, { ...options, onOutput: (chunk) => watch.push(chunk), onStart: (f) => (stop = f) });
    return { ...result, stalled };
  } catch (error) {
    // Ending the client on purpose is not a lost console.
    if (!stalled) throw error;
    return { code: -1, timedOut: false, note: '', stalled };
  } finally {
    clearInterval(timer);
    watch.end();
  }
}

/** Waits until the console has ended the job; false when it does not. */
async function jobEnded(transport, jobsBefore) {
  for (let i = 0; i < 10; i++) {
    const status = await transport.status().catch(() => null);
    if (status && !(status.jobs_active > jobsBefore)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/**
 * Runs the tests on the console; with "pc.whenAway", on this PC when the
 * console is not to be had (exit code 3: off, paused, busy, slow, lost on
 * the way) or when the run broke there and left no results, so the caller
 * gets one answer either way. A run that broke is told apart in the
 * output: it is something to look at.
 */
export async function run(config, options, there = runThere) {
  if (!config.pc.whenAway || options.local || options.dryRun || options.syncOnly) return there(config, options);
  let broke;
  try {
    const outcome = await there(config, options);
    if (!outcome.broke) return outcome;
    broke = outcome.broke;
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    if (error.exitCode === 3) {
      options.log(`${error.message}; running on this PC instead`);
      return runHere(config, options, `it ran on this PC: ${error.message}`);
    }
    // 4: the files did not get there.
    if (error.exitCode !== 4) throw error;
    options.log(error.message);
    broke = error.message.split('\n')[0].replace(/:$/, '');
  }
  options.log('THE RUN BROKE ON THE CONSOLE; running all of it on this PC instead');
  return runHere(config, options, `the run broke on the console, so it ran on this PC: ${broke}`);
}

/** The whole run on this PC, in the project itself, with its own vitest. */
async function runHere(config, options, note) {
  const { log } = options;
  const write = options.write ?? ((text) => process.stdout.write(text));
  const timeoutSeconds = options.timeoutSeconds ?? config.timeoutSeconds;
  const waitSeconds = options.waitSeconds ?? 1800;
  const cacheDir = cacheDirFor(config.name);
  const resultsFile = options.json ? path.resolve(options.json) : path.join(cacheDir, 'results.json');
  fs.mkdirSync(cacheDir, { recursive: true });
  const outcome = { results: null, notes: [note], where: 'this PC' };
  let unhandled = false;
  const pc = await startOnPc(config, {
    args: options.vitestArgs ?? [],
    timeoutSeconds,
    waitSeconds,
    resultsFile: path.join(cacheDir, `results.pc.${process.pid}.json`),
    onOutput: (chunk) => {
      if (/caught \d+ unhandled error/.test(String(chunk))) unhandled = true;
      write(String(chunk));
    },
  }).done;
  if (pc.timedOut || !pc.results) {
    log(pc.timedOut ? `no end in ${timeoutSeconds + waitSeconds} s on this PC, waiting included; the run was stopped` : `vitest ended with code ${pc.code} on this PC and left no results`);
    return { ...outcome, exitCode: !pc.timedOut && pc.code === 1 ? 1 : 4 };
  }
  fs.mkdirSync(path.dirname(resultsFile), { recursive: true });
  fs.writeFileSync(resultsFile, JSON.stringify(pc.results));
  const { files, tests } = countResults(pc.results);
  const clean = !unhandled && (pc.code === 0 || files.failed > 0);
  const passed = pc.code === 0;
  log(
    `${passed ? 'PASSED' : 'FAILED'} on this PC: test files ${files.passed} passed, ${files.failed} failed, ${files.skipped} skipped; ` +
      `tests ${tests.passed} passed, ${tests.failed} failed (${seconds(pc.ms)})`,
  );
  log(`results: ${resultsFile}`);
  return { ...outcome, exitCode: passed ? 0 : 1, results: pc.results, clean, resultsFile };
}

/**
 * Runs the tests. Returns `{ exitCode, results }`; exit codes as in the
 * README: 0 passed, 1 tests failed, 3 console unavailable, 4 the run
 * itself failed. For the summary it also returns `clean`, `onlyThere`,
 * `notes`, `where` and `resultsFile` (see summary.mjs), and `broke`, the
 * reason, when the run left no results for a cause that is not the
 * caller's (a time limit is). `options.write` takes vitest's output; default: standard output.
 */
async function runThere(config, options) {
  const log = options.log;
  const write = options.write ?? ((text) => process.stdout.write(text));
  const notes = [];
  const started = Date.now();
  // Read first: a paused console costs the caller nothing but this.
  const paused = options.local ? null : readPause();
  if (paused && !options.dryRun) throw new UserError(describePause(paused), 3);
  let transport = null;
  let status = null;
  let offline = false;
  try {
    if (paused) throw new UserError(describePause(paused), 3);
    transport = options.local ? new LocalTransport() : new ConsoleTransport({ nodePath: config.console.node });
    status = await transport.status({ start: !options.dryRun, log });
  } catch (error) {
    if (!options.dryRun) throw error;
    offline = true;
    log(`${error.message}; showing what a first run would send`);
  }
  // Only now: a console that is off should cost the caller next to nothing.
  const planned = plan(config, { local: options.local, log });
  for (const line of warnings(planned)) log('warning: ' + line);
  if (status?.jobs_active > 0) log(`the console is running ${status.jobs_active} other job(s); times will be worse`);

  addDependencies(planned, config, { log });
  const { remoteRoot, cacheDir } = planned;

  // The files that stay on the PC, less what the caller's filters leave out.
  const { filters } = splitArgs(options.vitestArgs ?? []);
  const vitestDir = path.join(config.root, config.vitest.root);
  const pcFiles = planned.pc.matched.filter((rel) => passesFilters(path.join(config.root, rel), filters, vitestDir));
  let pcRun = null;

  let release = () => {};
  if (!options.local && !options.dryRun) {
    release = await acquireLock(path.join(path.dirname(cacheDir), 'console.lock'), { waitSeconds: options.waitSeconds ?? 1800, log });
  }
  try {
    // Asked under the lock: with a job of this PC running it answers nobody.
    const inApp = !options.dryRun && (await transport.findApp());
    if (inApp) log("ps5-worker's application is open on the console; the tests run in it");
    // An open application is what makes the console fast.
    if (options.ifFast && !options.dryRun && !options.local && !inApp) await requireFast(transport, config.fastMemoryNs, log);
    let synced = null;
    if (!options.noSync) {
      synced = await sync({
        transport,
        remoteRoot,
        cacheDir,
        want: planned.want,
        sources: planned.sources,
        first: planned.first,
        log,
        dryRun: options.dryRun,
        offline,
      });
      const what = synced.sent || synced.removed ? `${synced.sent} sent, ${synced.removed} removed` : 'nothing changed';
      log(`files: ${synced.total} needed, ${what}${options.dryRun ? ' (dry run, nothing done)' : ` (${seconds(synced.ms)})`}`);
    }
    if (options.dryRun) {
      if (options.verbose) {
        for (const rel of synced.send.slice(0, 200)) log('  send ' + rel);
        for (const rel of synced.remove.slice(0, 200)) log('  remove ' + rel);
      }
      log(`packages: ${Object.entries(planned.collected.dependencies).map(([n, v]) => `${n}@${v}`).join(' ') || '(none besides vitest)'}`);
      if (pcFiles.length) log(`test files that stay on this PC: ${pcFiles.length}`);
      return { exitCode: 0, results: null };
    }
    if (options.syncOnly) return { exitCode: 0, results: null };

    const state = (name) => `${remoteRoot}/${STATE_DIR}/${name}`;
    const userArgs = [...config.vitest.args, ...options.vitestArgs].map((a) => replaceAll(a, config.root, remoteRoot));
    // The bundler's WebAssembly build makes Node print a warning in every thread.
    const quiet = '--disable-warning=ExperimentalWarning';
    const args = [
      quiet,
      state('start.cjs'),
      `${remoteRoot}/node_modules/vitest/vitest.mjs`,
      state('results.json'),
      'run',
      `--config=${planned.vitestConfig}`,
      `--execArgv=--require=${state('tmpdir-preload.cjs')}`,
      `--execArgv=${quiet}`,
    ];
    if (!has(userArgs, '--pool')) args.push('--pool=threads');
    if (!has(userArgs, '--maxWorkers')) args.push(`--maxWorkers=${options.threads ?? (inApp ? config.console.appThreads : config.threads)}`);
    if (!has(userArgs, '--reporter')) args.push('--reporter=default');
    args.push(`--reporter=${state('progress-reporter.mjs')}`, '--reporter=json', `--outputFile.json=${state('results.json')}`);
    for (const rel of planned.pc.matched) args.push(`--exclude=${escapeGlob(path.posix.relative(planned.vitestRoot, rel))}`);
    if (pcFiles.length) args.push('--passWithNoTests');
    // A run that stopped at the first failure says nothing of the files
    // after it, so a second try on the PC could not make it a pass.
    const retry = config.pc.retryFailed && !has(userArgs, '--bail');
    if (retry) args.push('--bail=0');
    args.push(...userArgs);

    const color = process.stdout.isTTY && !process.env.NO_COLOR;
    const env = {
      ...BUNDLER_ENV,
      ...(color ? { FORCE_COLOR: '1' } : { NO_COLOR: '1' }),
      // The daemon's programs and the application are two users on the
      // console, and a test's private directory (mode 0700) is closed to
      // the other one.
      PS5_TMPDIR: state(inApp || options.local ? 'tmp' : 'tmp-daemon'),
      PS5_VITEST_BEAT_MS: String(BEAT_MS),
      ...config.env,
    };
    const timeoutSeconds = options.timeoutSeconds ?? config.timeoutSeconds;
    const onPc = (files) =>
      startOnPc(config, { files, args: options.vitestArgs, timeoutSeconds, waitSeconds: options.waitSeconds ?? 1800, resultsFile: path.join(cacheDir, `results.pc.${process.pid}.json`) });
    if (pcFiles.length) {
      log(`${pcFiles.length} test files run on this PC meanwhile`);
      pcRun = onPc(pcFiles);
    }
    const where = options.local ? 'this PC (local mode)' : 'the console';
    let unhandled = false;
    let runStarted = 0;
    const once = async () => {
      unhandled = false;
      runStarted = Date.now();
      const out = rewriter(transport, remoteRoot, config.root, (text) => {
        if (/caught \d+ unhandled error/.test(text)) unhandled = true;
        write(text);
      });
      const result = await watchedNode(transport, args, {
        cwd: planned.vitestRoot === '.' ? remoteRoot : `${remoteRoot}/${planned.vitestRoot}`,
        env,
        timeoutSeconds,
        stallSeconds: config.stallSeconds,
        onOutput: (chunk) => out.push(chunk),
      });
      out.end();
      if (result.stalled) {
        log(`the run on ${where} stopped making progress ${result.stalled.seconds} s ago and was ended`);
        for (const line of result.stalled.lines) log(`  ${line}`);
        const kept = path.join(cacheDir, 'stalls.jsonl');
        fs.appendFileSync(kept, JSON.stringify({ at: new Date().toISOString(), where: transport.kind, args: userArgs, ...result.stalled }) + '\n');
      }
      return result;
    };
    let result = await once();
    if (result.stalled) {
      // Silence also comes from a console that was turned off: that is
      // exit code 3, not a run that stops.
      await transport.status();
      // The application ends the job when the client goes away, and the
      // next connection waits for it to come back.
      if (!inApp && !(await jobEnded(transport, status?.jobs_active ?? 0))) {
        log(`${where} still has the job that was ended; not trying again`);
        return { exitCode: 4, results: null, broke: 'it stopped making progress, and the job could not be ended' };
      }
      log('starting it again, once; the output above does not count');
      notes.push(`the run on ${where} stopped making progress and was started again`);
      result = await once();
      if (result.stalled) {
        log(`stopped twice: run these tests on the PC, or raise "stallSeconds" (${config.stallSeconds}) if they are only slow`);
        return { exitCode: 4, results: null, broke: 'it stopped making progress twice' };
      }
    }

    const resultsFile = options.json ? path.resolve(options.json) : path.join(cacheDir, 'results.json');
    fs.rmSync(resultsFile, { force: true });
    let results = null;
    if (!result.timedOut) {
      const raw = path.join(cacheDir, 'results.raw.json');
      fs.rmSync(raw, { force: true });
      if (await transport.download(state('results.json'), raw)) {
        const text = replaceAll(fs.readFileSync(raw, 'utf8'), remoteRoot, config.root);
        try {
          results = JSON.parse(text);
          fs.mkdirSync(path.dirname(resultsFile), { recursive: true });
          fs.writeFileSync(resultsFile, text);
        } catch {
          results = null;
        }
        fs.rmSync(raw, { force: true });
      }
    }

    if (result.timedOut) {
      log(`no end in ${timeoutSeconds} s on ${where}; the run was stopped. Raise "timeoutSeconds" or --timeout`);
      return { exitCode: 4, results: null };
    }
    // With every file on the PC there is nothing to report from the console.
    if (!results && result.code === 0 && pcFiles.length) results = { success: true, testResults: [] };
    if (!results) {
      log(`vitest ended with code ${result.code} on ${where} and left no results${result.note ? `: ${result.note}` : ''}`);
      // Not 1, whatever vitest said: failed tests, and no tests found, leave results.
      return { exitCode: 4, results: null, broke: `vitest ended with code ${result.code} and left no results` };
    }
    const report = (place, r, ms) => {
      const { files, tests } = countResults(r);
      log(`${place}: test files ${files.passed} passed, ${files.failed} failed, ${files.skipped} skipped; tests ${tests.passed} passed, ${tests.failed} failed (run ${seconds(ms)})`);
    };
    report(where, results, Date.now() - runStarted);
    if (result.code !== 0 && result.code !== 1) {
      log(`vitest ended with code ${result.code} on ${where}${result.note ? `: ${result.note}` : ''}`);
      return { exitCode: 4, results, notes, where, resultsFile };
    }

    // Failed files and errors outside any test both end vitest with 1.
    const failedThere = results.testResults.filter((f) => fileState(f) === 'failed');
    let onlyThere = [];
    let clean = result.code === 0 || (failedThere.length > 0 && !unhandled);
    const finishOnPc = async (started_, title) => {
      const pc = await started_.done;
      pcRun = null;
      log(title);
      write(pc.output);
      if (pc.timedOut || !pc.results) {
        log(pc.timedOut ? `no end in time on this PC; the run was stopped` : `vitest ended with code ${pc.code} on this PC and left no results`);
        return false;
      }
      report('this PC', pc.results, pc.ms);
      const failed = pc.results.testResults.some((f) => fileState(f) === 'failed');
      if (pc.code !== 0 && !failed) clean = false;
      results = mergeResults(results, pc.results);
      return true;
    };
    let complete = true;
    if (pcRun) complete = await finishOnPc(pcRun, 'the files that stay on this PC:');
    if (complete && retry && failedThere.length > 0) {
      const rels = failedThere.map((f) => path.relative(config.root, f.name).split(path.sep).join('/'));
      if (rels.length > RETRY_LIMIT) {
        log(`${rels.length} files failed; more than ${RETRY_LIMIT} are not tried again on this PC`);
        notes.push(`more than ${RETRY_LIMIT} files failed on ${where}, so none was tried again on this PC`);
      } else {
        log(`${rels.length} files failed on ${where}; trying them on this PC, whose answer counts`);
        pcRun = onPc(rels);
        complete = await finishOnPc(pcRun, 'the second try, on this PC:');
        if (complete) {
          const state_ = new Map(results.testResults.map((f) => [f.name, fileState(f)]));
          onlyThere = failedThere.filter((f) => state_.get(f.name) !== 'failed');
          if (onlyThere.length) log(`failed only on ${where}: ${onlyThere.map((f) => path.relative(config.root, f.name)).join(', ')}`);
        }
      }
    }
    fs.writeFileSync(resultsFile, JSON.stringify(results));
    if (complete && !clean) log('vitest reported an error outside any test; see its output above');
    const { files, tests } = countResults(results);
    const passed = complete && clean && files.failed === 0 && tests.failed === 0;
    log(
      `${passed ? 'PASSED' : complete ? 'FAILED' : 'INCOMPLETE'}: test files ${files.passed} passed, ${files.failed} failed, ${files.skipped} skipped; ` +
        `tests ${tests.passed} passed, ${tests.failed} failed (whole command ${seconds(Date.now() - started)})`,
    );
    log(`results: ${resultsFile}`);
    return { exitCode: passed ? 0 : complete ? 1 : 4, results, clean, onlyThere, notes, where, resultsFile };
  } finally {
    pcRun?.stop();
    release();
  }
}
