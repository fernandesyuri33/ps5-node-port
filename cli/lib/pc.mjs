// SPDX-License-Identifier: MIT
// The part of a run that stays on the PC: test files the console cannot
// run, and a second try for the ones that failed there. They run in the
// project itself, with the project's own vitest and config.
import fs from 'node:fs';
import path from 'node:path';
import { findInstalled } from './deps.mjs';
import { runProcess } from './transport.mjs';
import { globToRegExp, UserError } from './util.mjs';

/** More failed files than this is not a limit of the console. */
export const RETRY_LIMIT = 50;

/** vitest options whose value can be the next argument. */
const TAKES_VALUE = new Set([
  '-t', '--testNamePattern', '-r', '--root', '-c', '--config', '--dir', '--project', '--exclude', '--environment',
  '--pool', '--maxWorkers', '--reporter', '--outputFile', '--bail', '--retry', '--shard', '--mode', '--execArgv',
  '--testTimeout', '--hookTimeout', '--teardownTimeout', '--slowTestThreshold', '--maxConcurrency', '--tagsFilter',
]);

/** Splits vitest arguments into file filters and options (with their values). */
export function splitArgs(args) {
  const filters = [];
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-')) filters.push(args[i]);
    else if (TAKES_VALUE.has(args[i]) && i + 1 < args.length) flags.push([args[i], args[++i]]);
    else flags.push([args[i]]);
  }
  return { filters, flags };
}

/** The files, relative to the project, that a list of patterns names. */
export function matchFiles(rels, patterns) {
  const tests = patterns.map((pattern) => ({ pattern, regexp: globToRegExp(pattern), used: false }));
  const matched = rels.filter((rel) => {
    // A pattern that names a directory takes everything under it.
    const parts = rel.split('/');
    const paths = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    let hit = false;
    for (const t of tests) {
      if (paths.some((p) => t.regexp.test(p))) hit = t.used = true;
    }
    return hit;
  });
  return { matched, unused: tests.filter((t) => !t.used).map((t) => t.pattern) };
}

/** Whether vitest, started in `dir`, would take `abs` with these filters. */
export function passesFilters(abs, filters, dir) {
  if (filters.length === 0) return true;
  const rel = path.relative(dir, abs).toLowerCase();
  return filters.some((given) => {
    const filter = given.replace(/:\d+$/, '');
    if (path.isAbsolute(filter) && abs.startsWith(filter)) return true;
    const relative = path.relative(dir, path.resolve(dir, filter)).toLowerCase();
    return rel.includes(filter.toLowerCase()) || (relative !== '' && rel.includes(relative));
  });
}

/** A path as a pattern that matches only itself. */
export function escapeGlob(text) {
  return text.replace(/[\\*?[\]{}()!+@|]/g, '\\$&');
}

/**
 * Starts vitest in the project for these files. The output is kept, not
 * shown: the console's is on the screen meanwhile. Returns
 * `{ done, stop }`; `done` gives `{ code, timedOut, results, output, ms }`.
 * Without `files` it is the whole run, in place of the console: the
 * caller's own filters, as many threads as the project itself uses, and
 * the output goes to `onOutput` as it comes. `waitSeconds` comes on top of
 * the time limit: "pc.command" may first stand in a line of the project's.
 */
export function startOnPc(config, { files, args, timeoutSeconds, waitSeconds = 0, resultsFile, onOutput }) {
  const cwd = path.join(config.root, config.vitest.root);
  let command = config.pc.command;
  if (!command) {
    const vitest = findInstalled('vitest', cwd);
    if (!vitest) throw new UserError(`vitest is not installed in the project (looked up from ${cwd})`);
    command = [process.execPath, path.join(vitest.real, 'vitest.mjs')];
  }
  const { filters, flags } = splitArgs(args);
  const own = ['--pool', '--maxWorkers', '--outputFile'];
  const kept = flags.filter(([flag]) => !own.some((o) => flag === o || flag.startsWith(o + '=') || flag.startsWith(o + '.')));
  const all = [
    ...command.slice(1),
    'run',
    '--cache=false', // nothing is written in the project
    ...(files ? [`--maxWorkers=${config.pc.threads}`] : (config.vitest.test?.exclude ?? []).map((p) => `--exclude=${p}`)),
    ...(kept.some(([flag]) => flag.startsWith('--reporter')) ? [] : ['--reporter=default']),
    '--reporter=json',
    `--outputFile.json=${resultsFile}`,
    ...kept.flat(),
    ...(files ? files.map((rel) => path.relative(cwd, path.join(config.root, rel))) : filters),
  ];
  fs.rmSync(resultsFile, { force: true });
  const started = Date.now();
  let output = '';
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const child = runProcess(command[0], all, {
    cwd,
    env: { ...process.env, ...(color ? { FORCE_COLOR: '1' } : { NO_COLOR: '1' }) },
    timeoutMs: (timeoutSeconds + waitSeconds) * 1000,
    onOutput: (chunk) => {
      output += chunk;
      onOutput?.(chunk);
    },
    mergeStderr: true,
    group: true,
  });
  const done = child.then((result) => {
    let results = null;
    try {
      results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
    } catch {
      // No results: the caller says so, with the output.
    }
    fs.rmSync(resultsFile, { force: true });
    output = output.replace(/^JSON report written to .*\n/gm, '');
    if (result.code === -1 && result.stderr) output += result.stderr + '\n';
    return { code: result.code, timedOut: result.killed, results, output, ms: Date.now() - started };
  });
  return { done, stop: child.stop };
}

/** One file of vitest's JSON results: "passed", "failed" or "skipped". */
export function fileState(file) {
  if (file.status === 'failed') return 'failed';
  // A file whose tests were all skipped comes back as "passed".
  return (file.assertionResults ?? []).some((a) => a.status === 'passed' || a.status === 'failed') ? 'passed' : 'skipped';
}

/** Test files and tests of vitest's JSON results, counted. */
export function countResults(results) {
  const files = { passed: 0, failed: 0, skipped: 0 };
  const tests = { passed: 0, failed: 0 };
  for (const file of results.testResults ?? []) {
    files[fileState(file)]++;
    for (const a of file.assertionResults ?? []) if (a.status in tests) tests[a.status]++;
  }
  return { files, tests };
}

/** Results of two runs as one; a file in both is taken from `later`. */
export function mergeResults(first, later) {
  if (!later) return first;
  if (!first) return later;
  const replaced = new Set((later.testResults ?? []).map((f) => f.name));
  const testResults = [...(first.testResults ?? []).filter((f) => !replaced.has(f.name)), ...(later.testResults ?? [])];
  const merged = { ...first, testResults };
  const { files, tests } = countResults(merged);
  const all = testResults.flatMap((f) => f.assertionResults ?? []);
  const suites = (list) => new Set(list.flatMap(([name, a]) => (a.ancestorTitles ?? []).map((_, i) => JSON.stringify([name, ...a.ancestorTitles.slice(0, i + 1)])))).size;
  const named = testResults.flatMap((f) => (f.assertionResults ?? []).map((a) => [f.name, a]));
  const failedSuites = suites(named.filter(([, a]) => a.status === 'failed')) + files.failed;
  const totalSuites = suites(named) + testResults.length;
  return Object.assign(merged, {
    numTotalTests: all.length,
    numPassedTests: tests.passed,
    numFailedTests: tests.failed,
    numPendingTests: all.filter((a) => a.status === 'skipped' || a.status === 'pending').length,
    numTodoTests: all.filter((a) => a.status === 'todo').length,
    numTotalTestSuites: totalSuites,
    numFailedTestSuites: failedSuites,
    numPassedTestSuites: totalSuites - failedSuites,
    success: files.failed === 0 && tests.failed === 0,
  });
}
