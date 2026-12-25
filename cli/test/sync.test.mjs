// SPDX-License-Identifier: MIT
// The sync against a directory of this PC standing in for the console.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { hashFiles, listFiles } from '../lib/files.mjs';
import { STATE_DIR, sync } from '../lib/sync.mjs';
import { LocalTransport } from '../lib/transport.mjs';
import { hashBytes } from '../lib/util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = {
  [`${STATE_DIR}/apply.cjs`]: path.join(HERE, '../console/apply.cjs'),
  [`${STATE_DIR}/unpack.cjs`]: path.join(HERE, '../../tools/unpack.js'),
};

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-vitest-sync-'));
  const project = path.join(base, 'project');
  fs.mkdirSync(project);
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), text);
  };
  const remoteRoot = path.join(base, 'remote');
  const transport = new LocalTransport();
  const uploads = [];
  const upload = transport.upload.bind(transport);
  transport.upload = async (local, remote) => {
    uploads.push(path.relative(remoteRoot, remote));
    return upload(local, remote);
  };
  let nodeRuns = 0;
  const node = transport.node.bind(transport);
  transport.node = async (...args) => {
    nodeRuns++;
    return node(...args);
  };
  const go = async () => {
    const { files } = listFiles(project, ['.'], []);
    const want = hashFiles(files);
    const sources = Object.fromEntries(files.map((f) => [f.rel, { abs: f.abs }]));
    for (const [rel, abs] of Object.entries(SCRIPTS)) {
      want[rel] = hashBytes(fs.readFileSync(abs));
      sources[rel] = { abs };
    }
    uploads.length = 0;
    nodeRuns = 0;
    const summary = await sync({
      transport,
      remoteRoot,
      cacheDir: path.join(base, 'cache'),
      want,
      sources,
      first: Object.keys(SCRIPTS),
      log: () => {},
    });
    return { summary, uploads: [...uploads], nodeRuns };
  };
  const remote = (rel) => path.join(remoteRoot, rel);
  return { base, project, write, go, remote };
}

test('sync sends everything once, then only what changed', async () => {
  const { project, write, go, remote, base } = setup();
  // "type": "module" at the root must not break the scripts sent along.
  write('package.json', '{"type":"module"}');
  for (let i = 0; i < 12; i++) write(`src/dir${i % 3}/file${i}.ts`, `export const v = ${i};\n`);

  const first = await go();
  assert.equal(first.summary.sent, 15);
  assert.equal(first.nodeRuns, 1, 'many files travel as one archive');
  assert.equal(fs.readFileSync(remote('src/dir2/file11.ts'), 'utf8'), 'export const v = 11;\n');
  assert.ok(!fs.existsSync(remote(`${STATE_DIR}/in.tar.gz`)), 'the archive is removed after unpacking');

  const second = await go();
  assert.deepEqual([second.summary.sent, second.summary.removed, second.uploads.length, second.nodeRuns], [0, 0, 0, 0]);

  write('src/dir0/file0.ts', 'export const v = "changed";\n');
  const third = await go();
  assert.equal(third.summary.sent, 1);
  assert.equal(third.nodeRuns, 0, 'a few files go one upload each');
  assert.ok(third.uploads.includes('src/dir0/file0.ts'));
  assert.equal(fs.readFileSync(remote('src/dir0/file0.ts'), 'utf8'), 'export const v = "changed";\n');

  // A file the tool did not send stays; files it sent and that are gone here go.
  fs.writeFileSync(remote('src/dir1/made-by-a-test.txt'), 'kept');
  fs.rmSync(path.join(project, 'src/dir1'), { recursive: true });
  fs.rmSync(path.join(project, 'src/dir2'), { recursive: true });
  write('src/new.ts', 'export {};\n');
  const fourth = await go();
  assert.equal(fourth.summary.removed, 8);
  assert.ok(!fs.existsSync(remote('src/dir2')), 'a directory left empty is removed');
  assert.deepEqual(fs.readdirSync(remote('src/dir1')), ['made-by-a-test.txt']);
  assert.ok(fs.existsSync(remote('src/new.ts')));

  // Another PC, or a lost cache: the record on the remote side decides.
  fs.rmSync(path.join(base, 'cache'), { recursive: true });
  const fifth = await go();
  assert.deepEqual([fifth.summary.sent, fifth.summary.removed], [0, 0]);

  // A sync cut short leaves the id unset; the next one must not trust the copy on the PC.
  write('src/dir0/file3.ts', 'export const v = "again";\n');
  await go();
  fs.writeFileSync(remote('src/dir0/file3.ts'), 'damaged');
  fs.writeFileSync(remote(`${STATE_DIR}/state.id`), 'pending');
  const state = JSON.parse(fs.readFileSync(remote(`${STATE_DIR}/state.json`), 'utf8'));
  state['src/dir0/file3.ts'] = 'old-hash';
  fs.writeFileSync(remote(`${STATE_DIR}/state.json`), JSON.stringify(state));
  const last = await go();
  assert.equal(last.summary.sent, 1);
  assert.equal(fs.readFileSync(remote('src/dir0/file3.ts'), 'utf8'), 'export const v = "again";\n');
});

test('the delete list cannot reach outside the directory', async () => {
  const { write, go, remote, base } = setup();
  for (let i = 0; i < 10; i++) write(`a${i}.txt`, String(i));
  await go();
  const outside = path.join(base, 'outside.txt');
  fs.writeFileSync(outside, 'mine');
  const state = JSON.parse(fs.readFileSync(remote(`${STATE_DIR}/state.json`), 'utf8'));
  state['../outside.txt'] = 'x';
  fs.writeFileSync(remote(`${STATE_DIR}/state.json`), JSON.stringify(state));
  fs.writeFileSync(remote(`${STATE_DIR}/state.id`), 'tampered');
  await assert.rejects(go(), /unpacking failed/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'mine');
});
