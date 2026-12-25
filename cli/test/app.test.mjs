// SPDX-License-Identifier: MIT
// The application on the console, stood in for by a small server here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseArgs } from '../bin/ps5-tsc.mjs';
import { App } from '../lib/app.mjs';
import { collectSources } from '../lib/collect.mjs';
import { typecheck } from '../lib/typecheck.mjs';

const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-app-test-'));

/** Answers each whole job with `reply(job, socket)`. */
async function serve(reply) {
  const jobs = [];
  const server = net.createServer((socket) => {
    let text = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      text += chunk;
      if (!text.endsWith('\n\n')) return;
      jobs.push(text);
      reply(text, socket);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const app = new App({ host: '127.0.0.1', port: server.address().port, stamp: path.join(temporary(), 'stamp') });
  return { app, jobs, server };
}

test('application: arguments go out, the output and the exit code come back', async () => {
  const { app, jobs, server } = await serve((_, socket) => {
    // The ending cut in every place, and a mark of the tests' own reports before it.
    const pieces = ['one\n', '\x1e{"a":1}', '\x1e\n', 'two é', '\n', '\x1e', 'ps5-', 'exit 3', '\n'];
    const next = () => (pieces.length ? socket.write(pieces.shift(), () => setTimeout(next, 5)) : null);
    next();
  });
  assert.equal(await app.open(), true);
  let output = '';
  const result = await app.run(['-p', '1 + 1'], { timeoutSeconds: 5, onOutput: (t) => (output += t) });
  assert.deepEqual(result, { code: 3, timedOut: false, note: '' });
  assert.equal(output, 'one\n\x1e{"a":1}\x1e\ntwo é\n');
  assert.deepEqual(jobs, ['-p\n1 + 1\n\n']);
  assert.ok(app.reloading() > 0, 'the next run knows it may have to wait');
  server.close();
});

test('application: a time limit, a stop and a lost connection are told apart', async () => {
  const silent = await serve(() => {});
  assert.deepEqual(await silent.app.run(['x'], { timeoutSeconds: 0.1 }), { code: 124, timedOut: true, note: '' });
  assert.equal((await silent.app.run(['x'], { timeoutSeconds: 5, onStart: (stop) => setTimeout(stop, 50) })).code, -1);
  silent.server.close();
  const gone = await serve((_, socket) => socket.end('half'));
  await assert.rejects(gone.app.run(['x'], { timeoutSeconds: 5 }), (e) => e.exitCode === 3 && /lost/.test(e.message));
  gone.server.close();
});

test('application: closed is known at once, but not right after a job', async () => {
  const { app, server } = await serve(() => {});
  await new Promise((resolve) => server.close(resolve));
  let started = Date.now();
  assert.equal(await app.open(), false);
  assert.ok(Date.now() - started < 1000);
  app.ended();
  started = Date.now();
  setTimeout(() => server.listen(app.port, '127.0.0.1'), 400);
  assert.equal(await app.open(), true);
  assert.ok(Date.now() - started >= 300);
  server.close();
});

test('ps5-tsc: command line', () => {
  const o = parseArgs(['-p', 'a', '--project=b', '--threads', '3', '--', '--strict']);
  assert.deepEqual([o.projects, o.threads, o.args], [['a', 'b'], 3, ['--strict']]);
  assert.throws(() => parseArgs(['a.ts']), /unknown argument/);
  assert.throws(() => parseArgs(['--', '--watch']), /cannot be passed on/);
});

test('ps5-tsc: what goes along', () => {
  const root = fs.realpathSync(temporary());
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  execFileSync('git', ['init', '-q', root]);
  write('.gitignore', '.env\ngen\nnode_modules\ndist\nother\n');
  write('src/a.ts', 'import data from "./used.json"; import { z } from "zod/v4"; import "@scope/pkg";');
  write('src/used.json', '{}');
  write('src/secret.json', '{}');
  write('.env', 'A=1');
  write('gen/code.ts', '');
  write('gen/notes.txt', '');
  write('dist/a.d.ts', '');
  write('node_modules/zod/index.d.ts', '');
  write('other/.git', '');
  write('other/b.ts', '');
  const { files, wanted } = collectSources(root);
  assert.deepEqual(files.map((f) => f.rel).sort(), ['gen/code.ts', 'src/a.ts', 'src/used.json']);
  assert.deepEqual([...wanted].sort(), ['@scope/pkg', 'tslib', 'typescript', 'zod']);
});

test('ps5-tsc: a checker of its own, results in the order asked, files sent once and again when lost', async () => {
  const root = fs.realpathSync(temporary());
  const cache = temporary();
  const before = process.env.PS5_VITEST_CACHE;
  process.env.PS5_VITEST_CACHE = cache;
  try {
    const write = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    execFileSync('git', ['init', '-q', root]);
    write('.gitignore', 'node_modules\n');
    write('a/tsconfig.json', '{}');
    write('b/tsconfig.json', '{}');
    write('b/x.ts', 'bad');
    write('node_modules/typescript/package.json', '{"version":"5.0.0"}');
    // Reports a project whose x.ts can be read, through the disk in memory.
    write(
      'node_modules/typescript/lib/typescript.js',
      'exports.sys = {}; exports.executeCommandLine = (sys) => { const t = sys.readFile(sys.getCurrentDirectory() + "/x.ts"); if (t) sys.write(sys.realpath("x.ts") + ": " + t + "\\n"); sys.exit(t ? 2 : 0); };',
    );
    const lines = [];
    const check = (projects) => typecheck({ projects, cwd: root, local: true, log: (l) => lines.push(l) });
    const first = await check(['b', 'a/tsconfig.json']);
    assert.equal(first.exitCode, 1);
    assert.deepEqual(first.checks.map((c) => [c.label, c.code, c.output]), [['b', 2, `${root}/b/x.ts: bad\n`], ['a/tsconfig.json', 0, '']]);
    assert.equal((await check(['a'])).exitCode, 0);
    const dir = path.join(cache, fs.readdirSync(cache).find((n) => n.startsWith('tsc-')), 'local');
    fs.writeFileSync(path.join(dir, 'sources.pack'), 'spoiled');
    assert.equal((await check(['a'])).exitCode, 0);
    assert.ok(lines.some((l) => /sending all of them/.test(l)));
    await assert.rejects(check(['c']), (e) => e.exitCode === 2);
  } finally {
    if (before === undefined) delete process.env.PS5_VITEST_CACHE;
    else process.env.PS5_VITEST_CACHE = before;
  }
});
