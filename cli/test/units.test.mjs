// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseArgs } from '../bin/ps5-vitest.mjs';
import { collectAliases, generateVitestConfig, loadConfig } from '../lib/config.mjs';
import { collectDependencies, findInstalled } from '../lib/deps.mjs';
import { diffManifests, hashFiles, listFiles } from '../lib/files.mjs';
import { packageName, scanImports } from '../lib/imports.mjs';
import { acquireLock } from '../lib/lock.mjs';
import { describePause, pause, readPause, resume } from '../lib/pause.mjs';
import { countResults, escapeGlob, matchFiles, mergeResults, passesFilters, splitArgs, startOnPc } from '../lib/pc.mjs';
import { requireFast, watchedNode } from '../lib/run.mjs';
import { OutputFile, summarize } from '../lib/summary.mjs';
import { writeTarGz } from '../lib/tar.mjs';
import { LocalTransport } from '../lib/transport.mjs';
import { Watch } from '../lib/watch.mjs';
import { globToRegExp, matcher, parseJsonc, UserError } from '../lib/util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UNPACK = path.join(HERE, '../../tools/unpack.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-vitest-test-'));
}

function writeTree(root, tree) {
  for (const [rel, text] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}

test('parseJsonc takes comments and trailing commas, and leaves strings alone', () => {
  const value = parseJsonc(`{
    // a comment
    "paths": { "@a/*": ["libs/a/*",], /* another */ },
    "text": "http://x/y, // not a comment ,}",
  }`);
  assert.deepEqual(value, { paths: { '@a/*': ['libs/a/*'] }, text: 'http://x/y, // not a comment ,}' });
});

test('glob patterns', () => {
  const yes = (glob, p) => assert.ok(globToRegExp(glob).test(p), `${glob} should match ${p}`);
  const no = (glob, p) => assert.ok(!globToRegExp(glob).test(p), `${glob} should not match ${p}`);
  yes('node_modules', 'node_modules');
  yes('node_modules', 'apps/api/node_modules');
  no('node_modules', 'apps/node_modules_old');
  yes('*.snap', 'src/a/b.snap');
  yes('src/**/*.spec.ts', 'src/a.spec.ts');
  yes('src/**/*.spec.ts', 'src/a/b/c.spec.ts');
  no('src/*.ts', 'src/a/b.ts');
  yes('dist/', 'dist');
  yes('apps/api/tmp/**', 'apps/api/tmp');
  no('a?c', 'a/c');
  yes('a.b', 'x/a.b');
  no('a.b', 'x/aXb');
  assert.ok(matcher(['*.md', 'tmp'])('docs/readme.md'));
  assert.ok(!matcher(['*.md', 'tmp'])('docs/readme.ts'));
});

test('import scanner', () => {
  const found = scanImports(`
    import a from 'pkg-a';
    import type { T } from 'types-only';
    import { b,
      c } from "@scope/pkg-b/deep";
    export * from 'pkg-c';
    export type { U } from 'types-only-2';
    import 'side-effect';
    const d = await import('pkg-d');
    const e = require('pkg-e');
    vi.mock('pkg-f', () => ({}));
    const g = await vi.importActual<typeof import('pkg-g')>('pkg-g');
    import rel from './relative';
    import fsx from 'node:fs';
  `);
  for (const name of ['pkg-a', '@scope/pkg-b/deep', 'pkg-c', 'side-effect', 'pkg-d', 'pkg-e', 'pkg-f', 'pkg-g', './relative', 'node:fs']) {
    assert.ok(found.has(name), name);
  }
  assert.ok(!found.has('types-only'));
  assert.ok(!found.has('types-only-2'));
  assert.equal(packageName('@scope/pkg-b/deep'), '@scope/pkg-b');
  assert.equal(packageName('lodash/get'), 'lodash');
  assert.equal(packageName('./x'), null);
  assert.equal(packageName('/abs'), null);
  assert.equal(packageName('#internal'), null);
  assert.equal(packageName('node:fs'), null);
  assert.equal(packageName('fs/promises'), null);
  assert.equal(packageName('virtual:thing'), null);
});

test('listFiles applies excludes, follows links to files and leaves links to directories', () => {
  const root = tempDir();
  writeTree(root, {
    'src/a.ts': 'a',
    'src/deep/b.ts': 'b',
    'src/deep/b.snap': 's',
    'src/node_modules/x/index.js': 'x',
    'dist/out.js': 'o',
    'package.json': '{}',
  });
  fs.symlinkSync(path.join(root, 'src/a.ts'), path.join(root, 'src/link.ts'));
  fs.symlinkSync(path.join(root, 'src/deep'), path.join(root, 'src/dirlink'));
  const { files, skippedLinks } = listFiles(root, ['src', 'package.json', 'src/a.ts'], ['*.snap']);
  assert.deepEqual(files.map((f) => f.rel), ['package.json', 'src/a.ts', 'src/deep/b.ts', 'src/link.ts']);
  assert.deepEqual(skippedLinks, ['src/dirlink']);
  assert.throws(() => listFiles(root, ['../outside'], []), UserError);
  assert.throws(() => listFiles(root, ['missing'], []), UserError);
  const hashes = hashFiles(files, 'p/');
  assert.equal(hashes['p/src/a.ts'], hashes['p/src/link.ts']);
});

test('diffManifests', () => {
  const { send, remove } = diffManifests({ a: '1', b: '2', c: '3' }, { a: '1', b: 'changed', d: '4' });
  assert.deepEqual(send.sort(), ['b', 'd']);
  assert.deepEqual(remove, ['c']);
});

test('the archive writer and the unpacker agree', async () => {
  const dir = tempDir();
  const long = 'a-rather-long-directory-name/'.repeat(5) + 'file with spaces and ação.txt';
  const big = Buffer.alloc(3 * 1024 * 1024 + 17, 7);
  fs.writeFileSync(path.join(dir, 'big.bin'), big);
  await writeTarGz(path.join(dir, 'a.tar.gz'), [
    { name: 'short.txt', data: Buffer.from('hello') },
    { name: long, data: Buffer.from('long name') },
    { name: 'empty', data: Buffer.alloc(0) },
    { name: 'exact/512', data: Buffer.alloc(512, 1) },
    { name: 'dir/big.bin', abs: path.join(dir, 'big.bin') },
  ]);
  const out = path.join(dir, 'out');
  const report = JSON.parse(execFileSync(process.execPath, [UNPACK, path.join(dir, 'a.tar.gz'), out], { encoding: 'utf8' }));
  assert.equal(report.files, 5);
  assert.equal(fs.readFileSync(path.join(out, 'short.txt'), 'utf8'), 'hello');
  assert.equal(fs.readFileSync(path.join(out, long), 'utf8'), 'long name');
  assert.equal(fs.statSync(path.join(out, 'empty')).size, 0);
  assert.equal(fs.statSync(path.join(out, 'exact/512')).size, 512);
  assert.ok(fs.readFileSync(path.join(out, 'dir/big.bin')).equals(big));
  // The system's tar reads it too.
  const listed = execFileSync('tar', ['-tzf', path.join(dir, 'a.tar.gz')], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(listed, ['short.txt', long, 'empty', 'exact/512', 'dir/big.bin']);
});

test('files of another user: the unpacker replaces them, and leftovers of a run do not stop the next', { skip: process.getuid?.() === 0 }, async () => {
  const root = tempDir();
  const archive = path.join(root, 'in.tar.gz');
  await writeTarGz(archive, [{ name: 'a.txt', data: Buffer.from('new') }]);
  writeTree(root, { 'out/a.txt': 'old' });
  // A mode that keeps this user out stands in for the other one.
  fs.chmodSync(path.join(root, 'out/a.txt'), 0o444);
  execFileSync(process.execPath, [UNPACK, archive, path.join(root, 'out')]);
  assert.equal(fs.readFileSync(path.join(root, 'out/a.txt'), 'utf8'), 'new');

  const start = path.join(HERE, '../console/start.cjs');
  writeTree(root, { 'tmp/closed/x': '', 'tmp/open/x': '', 'entry.mjs': 'console.log("vitest was here")', 'results.json': 'old' });
  fs.chmodSync(path.join(root, 'tmp/closed'), 0);
  try {
    const output = execFileSync(process.execPath, [start, path.join(root, 'entry.mjs'), path.join(root, 'results.json')], {
      env: { ...process.env, PS5_TMPDIR: path.join(root, 'tmp') },
      encoding: 'utf8',
      stdio: 'pipe',
    });
    assert.equal(output, 'vitest was here\n');
    assert.deepEqual(fs.readdirSync(path.join(root, 'tmp')), ['closed']);
    assert.ok(!fs.existsSync(path.join(root, 'results.json')));
  } finally {
    fs.chmodSync(path.join(root, 'tmp/closed'), 0o700);
  }
});

test('config: checks, aliases from a tsconfig, generated vitest config', () => {
  const root = tempDir();
  writeTree(root, {
    'tsconfig.base.json': `{
      // paths as a monorepo writes them
      "compilerOptions": { "baseUrl": ".", "paths": {
        "@scope/lib-a": ["libs/a/src/index.ts"],
        "@scope/lib-b/*": ["libs/b/src/*"],
      } }
    }`,
    'apps/app/ps5-vitest.config.json': JSON.stringify({
      name: 'app',
      root: '../..',
      files: ['apps/app', 'libs'],
      vitest: {
        root: 'apps/app',
        aliasesFrom: 'tsconfig.base.json',
        aliases: { '@scope/lib-c': 'libs/c/index.ts' },
        test: { include: ['src/**/*.test.ts'], exclude: ['src/slow/**'], environment: 'node' },
        args: ['--testTimeout=20000'],
      },
    }),
    'bad-name.json': JSON.stringify({ name: 'a b', files: ['x'] }),
    'unknown.json': JSON.stringify({ name: 'a', files: ['x'], fils: [] }),
    'both.json': JSON.stringify({ name: 'a', files: ['x'], vitest: { config: 'v.ts', aliases: { a: 'b' } } }),
  });
  const config = loadConfig(path.join(root, 'apps/app/ps5-vitest.config.json'));
  assert.equal(config.root, root);
  assert.equal(config.threads, 4);
  const aliases = collectAliases(config);
  assert.deepEqual(aliases, [
    { find: '^@scope/lib-a$', replacement: 'libs/a/src/index.ts' },
    { find: '^@scope/lib-b/(.*)$', replacement: 'libs/b/src/$1' },
    { find: '^@scope/lib-c$', replacement: 'libs/c/index.ts' },
  ]);
  assert.equal('@scope/lib-b/x/y'.replace(new RegExp(aliases[1].find), aliases[1].replacement), 'libs/b/src/x/y');
  assert.ok(!new RegExp(aliases[0].find).test('@scope/lib-a-other'));
  const text = generateVitestConfig({ base: '/data/w/app', vitestRoot: 'apps/app', aliases, test: config.vitest.test });
  assert.match(text, /root: "\/data\/w\/app\/apps\/app"/);
  assert.match(text, /replacement: "\/data\/w\/app\/libs\/b\/src\/\$1"/);
  assert.match(text, /\.\.\.configDefaults\.exclude, \.\.\.\["src\/slow\/\*\*"\]/);
  for (const bad of ['bad-name.json', 'unknown.json', 'both.json']) {
    assert.throws(() => loadConfig(path.join(root, bad)), UserError, bad);
  }
});

test('dependencies come from what the files import, at the versions installed', () => {
  const root = tempDir();
  const pkg = (name, version) => JSON.stringify({ name, version });
  writeTree(root, {
    'node_modules/top/package.json': pkg('top', '1.0.0'),
    'node_modules/renamed/package.json': pkg('real-name', '2.0.0'),
    'node_modules/extra/package.json': pkg('extra', '5.0.0'),
    'app/node_modules/nested/package.json': pkg('nested', '3.0.0'),
    'app/node_modules/top/package.json': pkg('top', '1.5.0'),
    'libs/ws/package.json': pkg('@scope/ws', '0.0.1'),
    'node_modules/by-variable/package.json': pkg('by-variable', '7.0.0'),
    'app/package.json': JSON.stringify({ name: 'app', dependencies: { 'by-variable': '^7', '@scope/ws': 'workspace:*' }, devDependencies: { 'dev-only': '1' } }),
    'app/eslint.config.mjs': "import 'lint-plugin';",
    'app/src/stub.test.ts': "vi.stubEnv('SOME_VARIABLE', '1'); vi.stubGlobal('fetch', f);",
    'app/src/a.ts': "import 'top'; import n from 'nested'; import r from 'renamed'; import w from '@scope/ws'; import al from '@alias/x'; import m from 'missing-one'; import type t from 'only-a-type';",
    'libs/ws/b.ts': "import 'top';\n// @vitest-environment jsdom\n",
    'app/src/types.d.ts': "import 'not-scanned';",
  });
  fs.mkdirSync(path.join(root, 'node_modules/@scope'), { recursive: true });
  fs.symlinkSync(path.join(root, 'libs/ws'), path.join(root, 'node_modules/@scope/ws'));
  const { files } = listFiles(root, ['app/src', 'app/package.json', 'app/eslint.config.mjs', 'libs'], []);
  const found = collectDependencies({
    files,
    root: path.join(root, 'app'),
    isAlias: (s) => s.startsWith('@alias/'),
    add: ['extra'],
    skip: [],
    scan: (rel) => !rel.includes('eslint.config'),
  });
  assert.deepEqual(found.dependencies, { 'by-variable': '7.0.0', extra: '5.0.0', nested: '3.0.0', renamed: 'npm:real-name@2.0.0', top: '1.5.0' });
  assert.deepEqual(found.workspace, ['@scope/ws']);
  assert.deepEqual(found.notInstalled, ['jsdom', 'missing-one']);
  assert.equal(found.conflicts.length, 1);
  assert.equal(findInstalled('nowhere', root), null);
});

test('command line: own options are taken, the rest goes to vitest', () => {
  const a = parseArgs(['-c', 'x.json', '--threads=5', 'src/a.test.ts', '-t', 'adds', '--testTimeout=20000', '--local']);
  assert.equal(a.command, 'run');
  assert.equal(a.config, 'x.json');
  assert.equal(a.threads, 5);
  assert.equal(a.local, true);
  assert.deepEqual(a.vitestArgs, ['src/a.test.ts', '-t', 'adds', '--testTimeout=20000']);
  assert.equal(parseArgs(['--summary', 'src']).summary, true);
  const b = parseArgs(['sync', '--dry-run', '--', '--config', 'kept']);
  assert.equal(b.command, 'sync');
  assert.equal(b.dryRun, true);
  assert.deepEqual(b.vitestArgs, ['--config', 'kept']);
  assert.throws(() => parseArgs(['--threads', 'many']), UserError);
  assert.throws(() => parseArgs(['--timeout']), UserError);
  // A command after the options would be taken for a file filter.
  assert.throws(() => parseArgs(['-c', 'x.json', 'run', '--summary']), /goes first/);
  assert.deepEqual(parseArgs(['-c', 'x.json', '--', 'run']).vitestArgs, ['run']);
  assert.deepEqual(parseArgs(['-t', 'run']).vitestArgs, ['-t', 'run']);
});

test('lock: one holder at a time, and a dead holder is replaced', async () => {
  const file = path.join(tempDir(), 'console.lock');
  const notes = [];
  const release = await acquireLock(file, { waitSeconds: 5, log: (line) => notes.push(line) });
  await assert.rejects(acquireLock(file, { waitSeconds: 0, log: (line) => notes.push(line) }), UserError);
  release();
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, '999999999\n/somewhere\n');
  const again = await acquireLock(file, { waitSeconds: 0, log: () => {} });
  assert.equal(Number(fs.readFileSync(file, 'utf8').split('\n')[0]), process.pid);
  again();
});

test('pause: on, off, and a run that is refused with exit code 3 before the console is asked', () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-vitest-pause-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-vitest-pause-project-'));
  const before = process.env.PS5_VITEST_CACHE;
  process.env.PS5_VITEST_CACHE = cache;
  try {
    assert.equal(readPause(), null);
    assert.equal(resume(), false);
    const first = pause('the owner is playing');
    assert.equal(first.reason, 'the owner is playing');
    assert.match(describePause(first), /paused on this PC since .*\(the owner is playing\)/);
    assert.equal(pause('').since, first.since, 'a second pause keeps the date');
    assert.equal(readPause().reason, 'the owner is playing');

    // The command itself: a wrong PS5_WORKER would give another message,
    // so this shows the pause is read first.
    fs.writeFileSync(path.join(project, 'ps5-vitest.config.json'), '{ "name": "pause-test", "files": ["a.ts"] }');
    fs.writeFileSync(path.join(project, 'a.ts'), 'export const a = 1;\n');
    const bin = fileURLToPath(new URL('../bin/ps5-vitest.mjs', import.meta.url));
    const env = { ...process.env, PS5_VITEST_CACHE: cache, PS5_WORKER: path.join(cache, 'no-such-checkout') };
    let failure = null;
    try {
      execFileSync(process.execPath, [bin, '--no-sync'], { cwd: project, env, stdio: 'pipe' });
    } catch (error) {
      failure = error;
    }
    assert.equal(failure?.status, 3);
    assert.match(String(failure.stderr) + String(failure.stdout), /the console is paused on this PC/);

    assert.equal(resume(), true);
    assert.equal(readPause(), null);
  } finally {
    if (before === undefined) delete process.env.PS5_VITEST_CACHE;
    else process.env.PS5_VITEST_CACHE = before;
    fs.rmSync(cache, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('files for the PC: patterns, filters, arguments', () => {
  const rels = ['app/src/a.test.ts', 'app/src/db/b.test.ts', 'app/src/db/c.test.ts', 'app/src/[id].test.ts'];
  assert.deepEqual(matchFiles(rels, ['app/src/a.test.ts', 'app/src/db/**', 'gone.test.ts']), {
    matched: rels.slice(0, 3),
    unused: ['gone.test.ts'],
  });
  assert.deepEqual(matchFiles(rels, []), { matched: [], unused: [] });

  assert.deepEqual(splitArgs(['src/a', '-t', 'adds two', '--bail=1', '--testTimeout', '9', 'src/b', '--no-isolate']), {
    filters: ['src/a', 'src/b'],
    flags: [['-t', 'adds two'], ['--bail=1'], ['--testTimeout', '9'], ['--no-isolate']],
  });

  const takes = (filter) => passesFilters('/p/app/src/db/b.test.ts', filter, '/p/app');
  assert.ok(takes([]));
  assert.ok(takes(['src/db']));
  assert.ok(takes(['DB/B.test']));
  assert.ok(takes(['/p/app/src/db/b.test.ts']));
  assert.ok(takes(['src/db/b.test.ts:12']));
  assert.ok(takes(['nothing', './src/db/']));
  assert.ok(!takes(['src/a']));
  assert.ok(!takes(['/p/other']));

  assert.equal(escapeGlob('src/[id]/(group)/a.test.ts'), 'src/\\[id\\]/\\(group\\)/a.test.ts');
});

test('results of the console and the PC as one: the later answer for a file counts', () => {
  const file = (name, ...states) => ({
    name,
    status: states.includes('failed') ? 'failed' : 'passed',
    assertionResults: states.map((status, i) => ({ status, title: `t${i}`, ancestorTitles: ['suite'] })),
  });
  const first = { success: false, startTime: 1, testResults: [file('/a', 'passed', 'passed'), file('/b', 'failed', 'passed'), file('/c', 'skipped')] };
  const merged = mergeResults(first, { testResults: [file('/b', 'passed', 'passed'), file('/d', 'passed')] });
  assert.deepEqual(countResults(merged), { files: { passed: 3, failed: 0, skipped: 1 }, tests: { passed: 5, failed: 0 } });
  assert.equal(merged.success, true);
  assert.equal(merged.numTotalTests, 6);
  assert.equal(merged.numPassedTests, 5);
  assert.equal(merged.startTime, 1);
  const still = mergeResults(first, { testResults: [file('/d', 'passed')] });
  assert.equal(still.success, false);
  assert.equal(still.numFailedTests, 1);
  // A file that could not be loaded fails with no test in it.
  assert.equal(mergeResults(first, { testResults: [{ name: '/b', status: 'failed', assertionResults: [] }] }).success, false);
  assert.equal(mergeResults(first, null), first);
});

test('the PC part: its command, its directory, its time limit', async () => {
  const root = tempDir();
  writeTree(root, {
    'app/fake.mjs': `
      import fs from 'node:fs';
      const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice(18);
      if (process.argv.includes('hang')) setInterval(() => {}, 1000);
      else fs.writeFileSync(out, JSON.stringify({ testResults: [], cwd: process.cwd(), argv: process.argv.slice(2) }));
    `,
  });
  const config = (extra) => ({
    root,
    vitest: { root: 'app' },
    pc: { command: [process.execPath, 'fake.mjs', ...extra], threads: 3 },
  });
  const resultsFile = path.join(root, 'out.json');
  const ok = await startOnPc(config([]), {
    files: ['app/src/a.test.ts'],
    args: ['src', '-t', 'adds', '--maxWorkers=9'],
    timeoutSeconds: 20,
    resultsFile,
  }).done;
  assert.equal(ok.code, 0);
  assert.equal(ok.results.cwd, fs.realpathSync(path.join(root, 'app')));
  assert.deepEqual(ok.results.argv, [
    'run', '--cache=false', '--maxWorkers=3', '--reporter=default', '--reporter=json', `--outputFile.json=${resultsFile}`, '-t', 'adds', 'src/a.test.ts',
  ]);
  const late = await startOnPc(config(['hang']), { files: ['app/a'], args: [], timeoutSeconds: 1, resultsFile }).done;
  assert.equal(late.timedOut, true);
  assert.equal(late.results, null);
});

test('--if-fast: exit code 3 on a slow console, and when it cannot be measured', async () => {
  const answering = (text, code = 0) => ({
    async node(args, { onOutput }) {
      onOutput(text);
      return { code, note: '' };
    },
  });
  const notes = [];
  await requireFast(answering('160\n'), 400, (line) => notes.push(line));
  assert.match(notes[0], /fast state \(160 ns/);
  await assert.rejects(requireFast(answering('581\n'), 400, () => {}), (e) => e instanceof UserError && e.exitCode === 3 && /slow state/.test(e.message));
  await assert.rejects(requireFast(answering('', 1), 400, () => {}), (e) => e instanceof UserError && e.exitCode === 3);
});

test('the preload gives a home directory where there is none, and leaves a real one alone', () => {
  const dir = tempDir();
  const preload = path.join(HERE, '../console/tmpdir-preload.cjs');
  const broken = path.join(dir, 'no-home.cjs');
  fs.writeFileSync(broken, "require('node:os').homedir = () => { throw new Error('uv_os_homedir'); };");
  const show = (requires, extra) => {
    const { HOME, ...rest } = process.env;
    const args = [...requires.flatMap((r) => ['--require', r]), '--input-type=module', '-e', "import { homedir, tmpdir } from 'node:os'; import fs from 'node:fs'; console.log(JSON.stringify([homedir(), process.env.HOME, tmpdir(), fs.existsSync(homedir())]))"];
    return JSON.parse(execFileSync(process.execPath, args, { env: { ...rest, PS5_TMPDIR: path.join(dir, 'tmp'), ...extra }, encoding: 'utf8' }));
  };
  const made = path.join(dir, 'tmp-home');
  assert.deepEqual(show([broken, preload], {}), [made, made, path.join(dir, 'tmp'), true]);
  assert.deepEqual(show([preload], { HOME: dir }), [dir, dir, path.join(dir, 'tmp'), true]);
});

const beatLine = (values) => `\x1e${JSON.stringify({ s: 0, steps: 0, ticks: 0, phase: 1, longest: 0, cpuMs: 0, running: [], waiting: [], ...values })}\x1e\n`;

test('the watch takes its lines out of the output, wherever they land', () => {
  let text = '';
  const watch = new Watch({ stallSeconds: 60, write: (t) => (text += t) });
  const all = ` ✓ one.te${beatLine({ steps: 1 })}st.ts\n${beatLine({ steps: 2 })} ✓ two.test.ts\n`;
  for (const char of all) watch.push(char);
  watch.push('the end, no line break');
  watch.end();
  assert.equal(text, ' ✓ one.test.ts\n ✓ two.test.ts\nthe end, no line break');
  assert.equal(watch.beats.length, 2);
});

test('the watch tells a stopped run from a slow one', () => {
  let now = 0;
  const make = (stallSeconds = 60) => new Watch({ stallSeconds, now: () => now, write: () => {} });
  const at = (seconds) => (now = seconds * 1000);

  // Tests running, the main thread answers, nothing happens.
  let watch = (at(0), make());
  for (let s = 0; s <= 60; s += 5) {
    at(s);
    watch.push(beatLine({ s, ticks: s, steps: 7, cpuMs: 1000 + s, running: ['a.test.ts'], waiting: ['/src/b.ts'] }));
    assert.equal(watch.stalled(), false);
  }
  at(61);
  assert.equal(watch.stalled(), true);
  const lines = watch.describe().join('\n');
  assert.match(lines, /main thread still answers/);
  assert.match(lines, /used 0\.1 s of processor time in those 60 s/);
  assert.match(lines, /not delivered: \/src\/b\.ts/);
  assert.match(lines, /not finished: a\.test\.ts/);

  // The same with a test allowed to take 100 s.
  watch = (at(0), make());
  for (let s = 0; s <= 110; s += 5) (at(s), watch.push(beatLine({ s, longest: 100 })));
  assert.equal(watch.stalled(), false);
  for (let s = 115; s <= 120; s += 5) (at(s), watch.push(beatLine({ s, longest: 100 })));
  assert.equal(watch.stalled(), true);

  // Before the tests a main thread that answers is enough.
  watch = (at(0), make());
  for (let s = 0; s <= 300; s += 5) (at(s), watch.push(beatLine({ s, phase: 0, ticks: s })));
  assert.equal(watch.stalled(), false);

  // Not a word from the process, whatever its tests are allowed.
  watch = (at(0), make());
  watch.push(beatLine({ longest: 1e6 }));
  at(59);
  assert.equal(watch.stalled(), false);
  at(61);
  assert.equal(watch.stalled(), true);
  assert.match(watch.describe().join('\n'), /whole process has been silent for 61 s/);

  // Turned off.
  watch = (at(0), make(0));
  at(1e6);
  assert.equal(watch.stalled(), false);
});

test('a run that stops is ended, and says what it was doing', async () => {
  const dir = tempDir();
  const entry = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return [path.join(HERE, '../console/start.cjs'), path.join(dir, name), path.join(dir, 'results.json')];
  };
  const run = async (args) => {
    let text = '';
    const result = await watchedNode(new LocalTransport(), args, {
      cwd: dir,
      env: { PS5_VITEST_BEAT_MS: '200', PS5_TMPDIR: path.join(dir, 'tmp') },
      timeoutSeconds: 60,
      stallSeconds: 2,
      checkMs: 100,
      onOutput: (t) => (text += t),
    });
    return { ...result, text };
  };
  const beat = "const beat = globalThis[Symbol.for('ps5-vitest.beat')];\n";
  const [blocked, fine] = await Promise.all([
    run(entry('blocked.mjs', `${beat}console.log('hello'); beat.phase(1); beat.step();
      setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0), 300);`)),
    run(entry('fine.mjs', `${beat}beat.phase(1); let n = 0;
      const t = setInterval(() => { beat.step(); if (++n === 40) { clearInterval(t); console.log('done'); } }, 100);`)),
  ]);
  assert.ok(blocked.stalled);
  assert.equal(blocked.text, 'hello\n');
  assert.match(blocked.stalled.lines.join('\n'), /main thread is blocked/);
  assert.equal(fine.stalled, null);
  assert.equal(fine.code, 0);
  assert.equal(fine.text, 'done\n');
});

test('summary: what failed, where, and nothing else', () => {
  const dir = tempDir();
  const output = new OutputFile(path.join(dir, 'output'));
  output.write(' ✓ a.test.ts (900 tests)\n');
  output.log('files: 3 needed');
  const failedTest = (title, message) => ({ status: 'failed', fullName: `suite ${title}`, title, failureMessages: [message] });
  const bad = {
    name: '/p/b.test.ts',
    status: 'failed',
    assertionResults: [{ status: 'passed', title: 'x' }, failedTest('adds', '\x1b[31mAssertionError: expected 1 to be 2\x1b[39m\n    at /p/src/b.ts:3:1\n    at /p/b.test.ts:14:5')],
  };
  const results = { testResults: [{ name: '/p/a.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }] }, bad, { name: '/p/c.test.ts', status: 'failed', message: 'Error: no module x\nmore', assertionResults: [] }] };
  const onlyThere = [{ name: '/p/d.test.ts', status: 'failed', assertionResults: [failedTest('y', 'spawn ENOSYS')] }];
  const text = summarize({ exitCode: 1, results, onlyThere, notes: ['started again'], resultsFile: '/r.json' }, { root: '/p', output, ms: 61000 });
  assert.equal(
    text,
    `FAILED: test files 1 passed, 2 failed, 0 skipped; tests 2 passed, 1 failed (61 s)
Note: started again

Failed (2 files):
  b.test.ts
    suite adds:14
      AssertionError: expected 1 to be 2
  c.test.ts
    Error: no module x

Failed only on the console, passed on this PC (1 file):
  d.test.ts (1 test)

Full output: ${output.file}
Results: /r.json
`,
  );
  assert.equal(fs.readFileSync(output.file, 'utf8'), ' ✓ a.test.ts (900 tests)\n[ps5-vitest] files: 3 needed\n');

  // Many failures stay short, and what is left out is counted.
  const many = { testResults: Array.from({ length: 25 }, (_, i) => ({ ...bad, name: `/p/${i}.test.ts`, assertionResults: [failedTest('p', 'no'), failedTest('q', 'x'.repeat(5000))] })) };
  const long = summarize({ exitCode: 1, results: many }, { root: '/p', output, ms: 1 });
  assert.match(long, /and 10 more failed tests in these files\n  and 5 more files\n/);
  assert.ok(long.length < 12000);
  fs.rmSync(dir, { recursive: true });
});

test('summary: an error outside any test, and a run that did not finish', () => {
  const dir = tempDir();
  const output = new OutputFile(path.join(dir, 'output'));
  output.write(' ✓ a.test.ts\nVitest caught 1 unhandled error during the test run.\nError: late\n');
  const results = { testResults: [{ name: '/p/a.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }] }] };
  const unclean = summarize({ exitCode: 1, results, clean: false }, { root: '/p', output, ms: 1 });
  assert.match(unclean, /^FAILED: .*1 passed, 0 failed/);
  assert.match(unclean, /An error outside any test:\n  Vitest caught 1.*\n  Error: late\n/);
  output.log('stopped twice: run these tests on the PC');
  const broken = summarize({ exitCode: 4, results: null }, { root: '/p', output, ms: 1 });
  assert.match(broken, /^THE RUN ITSELF FAILED: no results/);
  assert.match(broken, /What the tool said last:\n  stopped twice/);
  assert.match(summarize({ exitCode: 0, results }, { root: '/p', output, ms: 1 }), /^PASSED: .*\n\nFull output: .*\n$/);

  // The last ten outputs stay.
  for (let i = 10; i < 25; i++) fs.writeFileSync(path.join(dir, 'output', `20200101-0000${i}-1.log`), '');
  fs.rmSync(output.file); // its name has the second in it, and `last` can be made in the same one
  const last = new OutputFile(path.join(dir, 'output'));
  const left = fs.readdirSync(path.join(dir, 'output'));
  assert.equal(left.length, 10);
  assert.ok(left.includes(path.basename(last.file)) && left.includes('20200101-000024-1.log'));
  fs.rmSync(dir, { recursive: true });
});
