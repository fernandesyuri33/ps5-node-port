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
import { STATE_DIR, sync } from './sync.mjs';
import { ConsoleTransport, LocalTransport } from './transport.mjs';
import { hashBytes, hashText, replaceAll, seconds, UserError } from './util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Scripts that run where the tests run, by their name under .ps5-vitest/. */
const CONSOLE_SCRIPTS = {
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

  return { cacheDir, remoteRoot, vitestRoot, projectConfig, vitestConfig, files, tools, collected, want, sources, first };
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
 * Runs the tests. Returns `{ exitCode, results }`; exit codes as in the
 * README: 0 passed, 1 tests failed, 3 console unavailable, 4 the run
 * itself failed.
 */
export async function run(config, options) {
  const log = options.log;
  const started = Date.now();
  // Read first: a paused console costs the caller nothing but this.
  const paused = options.local ? null : readPause();
  if (paused && !options.dryRun) throw new UserError(describePause(paused), 3);
  const planned = plan(config, { local: options.local, log });
  for (const line of warnings(planned)) log('warning: ' + line);

  let transport = null;
  let status = null;
  let offline = false;
  try {
    if (paused) throw new UserError(describePause(paused), 3);
    transport = options.local ? new LocalTransport() : new ConsoleTransport({ nodePath: config.console.node });
    status = await transport.status();
  } catch (error) {
    if (!options.dryRun) throw error;
    offline = true;
    log(`${error.message}; showing what a first run would send`);
  }
  if (status?.jobs_active > 0) log(`the console is running ${status.jobs_active} other job(s); times will be worse`);

  addDependencies(planned, config, { log });
  const { remoteRoot, cacheDir } = planned;

  let release = () => {};
  if (!options.local && !options.dryRun) {
    release = await acquireLock(path.join(path.dirname(cacheDir), 'console.lock'), { waitSeconds: options.waitSeconds ?? 1800, log });
  }
  try {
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
    if (!has(userArgs, '--maxWorkers')) args.push(`--maxWorkers=${options.threads ?? config.threads}`);
    if (!has(userArgs, '--reporter')) args.push('--reporter=default');
    args.push('--reporter=json', `--outputFile.json=${state('results.json')}`, ...userArgs);

    const color = process.stdout.isTTY && !process.env.NO_COLOR;
    const env = {
      ...BUNDLER_ENV,
      ...(color ? { FORCE_COLOR: '1' } : { NO_COLOR: '1' }),
      PS5_TMPDIR: state('tmp'),
      ...config.env,
    };
    const timeoutSeconds = options.timeoutSeconds ?? config.timeoutSeconds;
    const out = rewriter(transport, remoteRoot, config.root, (text) => process.stdout.write(text));
    const runStarted = Date.now();
    const result = await transport.node(args, {
      cwd: planned.vitestRoot === '.' ? remoteRoot : `${remoteRoot}/${planned.vitestRoot}`,
      env,
      timeoutSeconds,
      onOutput: (chunk) => out.push(chunk),
    });
    out.end();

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

    const where = options.local ? 'this PC (local mode)' : 'the console';
    if (result.timedOut) {
      log(`no end in ${timeoutSeconds} s on ${where}; the run was stopped. Raise "timeoutSeconds" or --timeout`);
      return { exitCode: 4, results: null };
    }
    if (!results) {
      log(`vitest ended with code ${result.code} on ${where} and left no results${result.note ? `: ${result.note}` : ''}`);
      return { exitCode: result.code === 1 ? 1 : 4, results: null };
    }
    // A file whose tests were all skipped comes back as "passed".
    const count = { passed: 0, failed: 0, skipped: 0 };
    for (const file of results.testResults ?? []) {
      const ran = (file.assertionResults ?? []).some((a) => a.status === 'passed' || a.status === 'failed');
      count[file.status === 'failed' ? 'failed' : ran ? 'passed' : 'skipped']++;
    }
    log(
      `${where}: test files ${count.passed} passed, ${count.failed} failed, ${count.skipped} skipped; ` +
        `tests ${results.numPassedTests} passed, ${results.numFailedTests} failed ` +
        `(run ${seconds(Date.now() - runStarted)}, whole command ${seconds(Date.now() - started)})`,
    );
    log(`results: ${resultsFile}`);
    if (result.code !== 0 && result.code !== 1) return { exitCode: 4, results };
    return { exitCode: results.success && result.code === 0 ? 0 : 1, results };
  } finally {
    release();
  }
}
