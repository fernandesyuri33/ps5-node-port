// Preload: logs, on stderr, every worker thread and every child process
// the main thread starts, and each worker's first turn, first message
// and end. Use it when a run prints nothing and does not end:
//
//   node --require ./start-log.cjs node_modules/vitest/vitest.mjs run ...
//
// A line "child_process.fork(...)" on the console means the tool is
// using processes, which the console refuses (spawn fails with ENOSYS).
const wt = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const t0 = Date.now();
const log = (s) => fs.writeSync(2, `[start-log ${Date.now() - t0} ms] ${s}\n`);
const short = (f) => String(f).split(path.sep).slice(-2).join('/');

if (wt.isMainThread) {
  const Real = wt.Worker;
  let n = 0;
  class Logged extends Real {
    constructor(file, opts, ...rest) {
      const id = ++n;
      log(`new Worker #${id} ${short(file)}`);
      super(file, opts, ...rest);
      this.once('online', () => log(`#${id} online`));
      this.once('message', (m) => log(`#${id} first message ${String(JSON.stringify(m && (m.type || Object.keys(m)))).slice(0, 60)}`));
      this.once('error', (e) => log(`#${id} error ${e && e.message}`));
      this.once('exit', (c) => log(`#${id} exit ${c}`));
    }
  }
  wt.Worker = Logged;

  const cp = require('node:child_process');
  for (const k of ['fork', 'spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) {
    const real = cp[k];
    cp[k] = function (...a) { log(`child_process.${k}(${short(a[0])})`); return real.apply(this, a); };
  }
  require('node:module').syncBuiltinESMExports();
} else {
  setImmediate(() => log(`thread ${wt.threadId}: first loop turn`));
}
