// SPDX-License-Identifier: MIT
// A console that is off, that lost its daemon, or that goes away during a
// run. Small servers here stand in for its ports, and a script for
// ps5-worker's client.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { knock, startDaemon } from '../lib/reach.mjs';
import { run } from '../lib/run.mjs';
import { UserError } from '../lib/util.mjs';

const HOST = '127.0.0.1';
const temporary = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-reach-test-')));
const bin = (name) => fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url));

async function listen(onSocket = () => {}, port = 0) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    onSocket(socket);
  });
  await new Promise((resolve) => server.listen(port, HOST, resolve));
  return server;
}

async function closedPort() {
  const server = await listen();
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function write(root, tree) {
  for (const [rel, text] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), typeof text === 'string' ? text : JSON.stringify(text));
  }
}

function command(name, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin(name), ...args], { cwd, env: { ...process.env, NO_COLOR: '1', ...env } });
    let output = '';
    child.stdout.on('data', (c) => (output += c));
    child.stderr.on('data', (c) => (output += c));
    child.on('close', (code) => resolve({ code, output }));
  });
}

/** A checkout of ps5-worker whose client says yes to everything. */
function worker() {
  const root = temporary();
  write(root, { 'daemon/ps5ctl.py': 'print("{}")\n', 'daemon/daemon.elf': 'the daemon' });
  return root;
}

test('knock: open, refused, silent', async () => {
  const server = await listen();
  assert.equal(await knock(HOST, server.address().port), 'open');
  server.close();
  assert.equal(await knock(HOST, await closedPort()), 'refused');
  // An address kept for documentation: nobody answers there.
  const started = Date.now();
  assert.equal(await knock('192.0.2.1', 9, 200), 'silent');
  assert.ok(Date.now() - started < 1500);
});

test('a missing daemon is sent once, also when two runs find it missing', async () => {
  const port = await closedPort();
  const received = [];
  let daemon = null;
  const loader = await listen((socket) => {
    const chunks = [];
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', async () => {
      received.push(Buffer.concat(chunks).toString());
      daemon ??= await listen(undefined, port);
    });
  });
  const dir = temporary();
  write(dir, { 'daemon.elf': 'the daemon' });
  const lines = [];
  const start = (loaderPort) =>
    startDaemon({ host: HOST, port, loaderPort, elf: path.join(dir, 'daemon.elf'), lockFile: path.join(dir, 'lock'), log: (l) => lines.push(l) });
  assert.equal(await start(await closedPort()), false, 'no loader: the console is off or not unlocked');
  assert.deepEqual(await Promise.all([start(loader.address().port), start(loader.address().port)]), [true, true]);
  assert.deepEqual(received, ['the daemon']);
  assert.equal(lines.length, 1);
  loader.close();
  daemon.close();
});

test('ps5-vitest: off or paused is exit code 3, and with "pc.whenAway" a run on the PC', async () => {
  const project = temporary();
  const closed = String(await closedPort());
  const env = { PS5_WORKER: worker(), PS5_HOST: HOST, PS5D_PORT: closed, PS5_PORT: closed, PS5_VITEST_CACHE: temporary() };
  const config = (pc) => ({ name: 'away', files: ['a.ts'], vitest: { test: { exclude: ['**/slow.test.ts'] } }, pc });
  write(project, {
    'a.ts': '',
    'fake.mjs': `
      import fs from 'node:fs';
      const args = process.argv.slice(2);
      fs.writeFileSync('argv.json', JSON.stringify(args));
      console.log('vitest was here');
      const status = args.includes('bad') ? 'failed' : 'passed';
      fs.writeFileSync(args.find((a) => a.startsWith('--outputFile.json=')).slice(18),
        JSON.stringify({ testResults: [{ name: process.cwd() + '/x.test.ts', status, assertionResults: [{ status, fullName: 'x' }] }] }));
      process.exitCode = status === 'failed' ? 1 : 0;
    `,
    'ps5-vitest.config.json': config({}),
  });
  const off = await command('ps5-vitest', ['src'], project, env);
  assert.equal(off.code, 3);
  assert.match(off.output, /is off, in rest mode, or not unlocked/);

  write(project, { 'ps5-vitest.config.json': config({ whenAway: true, command: [process.execPath, 'fake.mjs'] }) });
  const here = await command('ps5-vitest', ['src', '-t', 'adds', '--maxWorkers=9'], project, env);
  assert.equal(here.code, 0, here.output);
  assert.match(here.output, /not unlocked.*; running on this PC instead\n[^]*vitest was here\n[^]*PASSED on this PC: test files 1 passed/);
  const argv = JSON.parse(fs.readFileSync(path.join(project, 'argv.json'), 'utf8')).filter((a) => !a.startsWith('--outputFile'));
  // The project's own number of threads, and the caller's filters.
  assert.deepEqual(argv, ['run', '--cache=false', '--exclude=**/slow.test.ts', '--reporter=default', '--reporter=json', '-t', 'adds', 'src']);

  await command('ps5-vitest', ['pause', 'a game'], project, env);
  const bad = await command('ps5-vitest', ['--summary', 'bad'], project, env);
  assert.equal(bad.code, 1);
  assert.match(bad.output, /^FAILED: test files 0 passed, 1 failed/m);
  assert.match(bad.output, /^Note: it ran on this PC: the console is paused .*a game/m);
});

test('a run that broke on the console and left no results goes on, on the PC, and says so', async () => {
  const project = temporary();
  const before = process.env.PS5_VITEST_CACHE;
  process.env.PS5_VITEST_CACHE = temporary();
  try {
    write(project, {
      'a.ts': '',
      'fake.mjs': `
        import fs from 'node:fs';
        fs.writeFileSync(process.argv.find((a) => a.startsWith('--outputFile.json=')).slice(18),
          JSON.stringify({ testResults: [{ name: process.cwd() + '/x.test.ts', status: 'passed', assertionResults: [{ status: 'passed', fullName: 'x' }] }] }));
      `,
    });
    const go = async (whenAway, there) => {
      write(project, { 'ps5-vitest.config.json': { name: 'broke', files: ['a.ts'], pc: { whenAway, command: [process.execPath, 'fake.mjs'] } } });
      const lines = [];
      const config = loadConfig(path.join(project, 'ps5-vitest.config.json'));
      const outcome = await run(config, { log: (l) => lines.push(l), write: () => {}, vitestArgs: [] }, there);
      return { outcome, lines };
    };
    const broke = async () => ({ exitCode: 4, results: null, broke: 'vitest ended with code 1 and left no results' });

    const left = await go(true, broke);
    assert.equal(left.outcome.exitCode, 0);
    assert.equal(left.outcome.results.testResults.length, 1);
    assert.deepEqual(left.outcome.notes, ['the run broke on the console, so it ran on this PC: vitest ended with code 1 and left no results']);
    assert.ok(left.lines.some((l) => /BROKE ON THE CONSOLE/.test(l)));

    const unsent = await go(true, async () => {
      throw new UserError('unpacking failed where the tests run (exit code 1):\nEACCES', 4);
    });
    assert.equal(unsent.outcome.exitCode, 0);
    assert.match(unsent.outcome.notes[0], /so it ran on this PC: unpacking failed where the tests run \(exit code 1\)$/);

    // Without "whenAway", at a time limit, and for wrong usage nothing runs on the PC.
    assert.equal((await go(false, broke)).outcome.exitCode, 4);
    assert.equal((await go(true, async () => ({ exitCode: 4, results: null }))).outcome.exitCode, 4);
    await assert.rejects(go(true, async () => { throw new UserError('wrong'); }), (e) => e.exitCode === 2);
  } finally {
    if (before === undefined) delete process.env.PS5_VITEST_CACHE;
    else process.env.PS5_VITEST_CACHE = before;
  }
});

test('ps5-tsc: with "pc.whenAway", when the console is off and when it goes away half-way', async () => {
  const root = temporary();
  const checker = 'exports.sys = {}; exports.executeCommandLine = (sys) => { sys.write("checked " + sys.getCurrentDirectory() + "\\n"); sys.exit(0); };';
  write(root, {
    '.gitignore': 'node_modules\n',
    '.git/HEAD': 'ref: refs/heads/main\n',
    '.git/objects/.keep': '',
    '.git/refs/.keep': '',
    'a/tsconfig.json': '{}',
    'b/tsconfig.json': '{}',
    'node_modules/typescript/package.json': '{"version":"5.0.0"}',
    'node_modules/typescript/lib/typescript.js': checker,
    'all.cjs': 'console.log("the project\'s own check"); process.exitCode = 1;',
    'plain.json': { projects: ['a', 'b'] },
    'away.json': { projects: ['a', 'b'], pc: { whenAway: true, command: [process.execPath, 'all.cjs'] } },
  });
  const closed = String(await closedPort());
  const base = { PS5_WORKER: worker(), PS5_HOST: HOST, PS5_VITEST_CACHE: temporary() };
  const off = { ...base, PS5D_PORT: closed, PS5_PORT: closed };
  assert.equal((await command('ps5-tsc', ['-c', 'plain.json'], root, off)).code, 3);
  const whole = await command('ps5-tsc', ['-c', 'away.json'], root, off);
  assert.equal(whole.code, 1);
  assert.match(whole.output, /the project's own check\n/);
  const part = await command('ps5-tsc', ['-c', 'away.json', '-p', 'a'], root, off);
  assert.equal(part.code, 0, part.output);
  assert.match(part.output, new RegExp(`checked ${root}/a\n`));

  const daemon = await listen();
  let jobs = 0;
  const app = await listen((socket) => socket.once('data', () => (jobs++, socket.end('half'))));
  const lost = await command('ps5-tsc', ['-c', 'away.json', '-p', 'b'], root, {
    ...base,
    PS5D_PORT: String(daemon.address().port),
    PS5_APP_PORT: String(app.address().port),
  });
  assert.equal(jobs, 1);
  assert.equal(lost.code, 0, lost.output);
  assert.match(lost.output, /lost .* during the run.*; checking on this PC instead/);
  assert.match(lost.output, new RegExp(`checked ${root}/b\n`));
  app.close();

  // The checker ends before any project has its answer.
  const broken = await listen((socket) => socket.once('data', () => socket.end('no memory\n\x1eps5-exit 1\n')));
  const env = { ...base, PS5_VITEST_CACHE: temporary(), PS5D_PORT: String(daemon.address().port), PS5_APP_PORT: String(broken.address().port) };
  const broke = await command('ps5-tsc', ['-c', 'away.json', '-p', 'b'], root, env);
  assert.equal(broke.code, 0, broke.output);
  assert.match(broke.output, /no memory[^]*THE RUN BROKE ON THE CONSOLE; checking all of it on this PC instead/);
  assert.equal((await command('ps5-tsc', ['-c', 'plain.json', '-p', 'b'], root, env)).code, 4);
  daemon.close();
  broken.close();
});
