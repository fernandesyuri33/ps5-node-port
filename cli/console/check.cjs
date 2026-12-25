// SPDX-License-Identifier: MIT
// Runs TypeScript's own command line over packs of files held in memory.
// check.cjs <job.json>
'use strict';
const fs = require('node:fs');
const path = require('node:path').posix;
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const sha = (data) => require('node:crypto').createHash('sha1').update(data).digest('hex').slice(0, 20);

/** The unpacked bytes of a pack, in memory that every check can read; null when it is not the one asked for. */
function readPack({ file, hash }) {
  let data;
  try { data = fs.readFileSync(file); } catch { return null; }
  if (sha(data) !== hash) return null;
  const zlib = require('node:zlib');
  data = data.readUInt32LE(0) === 0xfd2fb528 ? zlib.zstdDecompressSync(data) : zlib.gunzipSync(data);
  const shared = new SharedArrayBuffer(data.length);
  Buffer.from(shared).set(data);
  return shared;
}

if (isMainThread) {
  const t0 = Date.now();
  const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  // Code 66: the PC has to send the files again.
  const packs = job.packs.map(readPack);
  if (packs.includes(null) || !fs.existsSync(job.typescript)) process.exit(66);
  const queue = job.checks.map((c, i) => ({ ...c, i }));
  const say = (o) => process.stdout.write('\x01' + JSON.stringify(o) + '\n');
  const lane = () => new Promise((resolve) => {
    const next = () => {
      const check = queue.shift();
      if (!check) return resolve();
      const started = Date.now();
      let sent = false;
      const w = new Worker(__filename, { workerData: { job, packs, check }, resourceLimits: { maxOldGenerationSizeMb: job.heapMb } });
      const finish = (r) => { if (!sent) { sent = true; say({ event: 'done', check: check.i, ms: Date.now() - started, ...r }); } };
      w.on('message', finish);
      w.on('error', (e) => finish({ code: 70, output: String(e && e.stack || e) + '\n' }));
      w.on('exit', () => { finish({ code: 70, output: 'the checker ended without a result\n' }); next(); });
    };
    next();
  });
  Promise.all(Array.from({ length: Math.min(job.threads, queue.length) }, lane)).then(() => say({ event: 'end', ms: Date.now() - t0 }));
} else {
  const { job, packs, check } = workerData;
  const T = Date.now();
  const ROOT = job.root;
  const files = new Map(), dirs = new Map(), links = new Map();
  const addDir = (d) => { let e = dirs.get(d); if (!e) { dirs.set(d, e = { files: [], dirs: [] }); const up = path.dirname(d); if (up !== d) addDir(up).dirs.push(path.basename(d)); } return e; };
  const addFile = (rel, buf) => { const p = ROOT + '/' + rel; if (!files.has(p)) addDir(path.dirname(p)).files.push(path.basename(p)); files.set(p, buf); };
  addDir(ROOT);
  for (const shared of packs) {
    const b = Buffer.from(shared), n = b.readUInt32LE(0), table = JSON.parse(b.toString('utf8', 4, 4 + n));
    let at = 4 + n;
    for (const [rel, len] of table.files) { addFile(rel, b.subarray(at, at + len)); at += len; }
    for (const rel of table.names) addFile(rel, null);
    for (const [from, to] of table.links) { const p = ROOT + '/' + from; links.set(p, ROOT + '/' + to); const e = addDir(path.dirname(p)); if (!e.dirs.includes(path.basename(p))) e.dirs.push(path.basename(p)); }
  }
  // Links only ever stand at <somewhere>/node_modules/<package>, and one path can go through several.
  const LINK = /\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/|$)/g;
  const follow = (p) => {
    LINK.lastIndex = 0;
    for (let m; (m = LINK.exec(p)); ) {
      const end = m.index + m[0].length, to = links.get(p.slice(0, end));
      if (to) { p = to + p.slice(end); LINK.lastIndex = to.length; } else LINK.lastIndex = m.index + 1;
    }
    return p;
  };
  const cache = new Map();
  const real = (p) => {
    const asked = p;
    let r = cache.get(asked);
    if (r !== undefined) return r;
    r = follow(path.resolve(check.cwd, p));
    cache.set(asked, r);
    return r;
  };
  const ts = require(job.typescript);
  const sys = ts.sys;
  let output = '';
  class Exit { constructor(code) { this.code = code; } }
  const read = (p) => { const b = files.get(real(p)); if (!b) return undefined;
    if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe))) return b.toString('utf16le', 2);
    return b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.toString('utf8', 3) : b.toString('utf8'); };
  const written = new Map();
  Object.assign(sys, {
    args: check.args, newLine: '\n', useCaseSensitiveFileNames: true,
    write: (s) => { output += s; }, writeOutputIsTTY: () => job.pretty === true,
    getWidthOfTerminal: () => job.width || 0,
    getCurrentDirectory: () => check.cwd,
    getExecutingFilePath: () => job.executing,
    fileExists: (p) => files.has(real(p)), directoryExists: (p) => dirs.has(real(p)),
    readFile: (p) => written.get(real(p)) ?? read(p), realpath: (p) => real(p),
    writeFile: (p, d) => { written.set(real(p), d); }, createDirectory: () => {}, deleteFile: (p) => { written.delete(real(p)); },
    getDirectories: (p) => (dirs.get(real(p))?.dirs ?? []).slice(),
    readDirectory: (p, ext, ex, inc, depth) => ts.matchFiles(p, ext, ex, inc, true, check.cwd, depth, (d) => { const e = dirs.get(real(d)); return e ? { files: e.files.slice().sort(), directories: e.dirs.slice().sort() } : { files: [], directories: [] }; }, (d) => real(d)),
    getModifiedTime: () => new Date(0), setModifiedTime: () => {}, watchFile: undefined, watchDirectory: undefined,
    getEnvironmentVariable: () => '', exit: (code) => { throw new Exit(code ?? 0); },
  });
  const ready = Date.now() - T;
  let code = 0;
  try { ts.executeCommandLine(sys, () => {}, check.args); } catch (e) { if (e instanceof Exit) code = e.code; else throw e; }
  parentPort.postMessage({ code, output, ready, heapMb: Math.round(process.memoryUsage().heapUsed / 1048576) });
}
