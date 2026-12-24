// Preload: counts the worker threads the main thread starts, by script, and how many were alive at once.
const wt = require('node:worker_threads');
const path = require('node:path');
if (wt.isMainThread) {
  let started = 0, alive = 0, peak = 0;
  const kinds = {}, peakKind = {}, aliveKind = {};
  const Real = wt.Worker;
  class Counted extends Real {
    constructor(file, ...rest) {
      super(file, ...rest);
      const k = path.basename(String(file));
      started++; alive++; if (alive > peak) peak = alive;
      kinds[k] = (kinds[k] || 0) + 1; aliveKind[k] = (aliveKind[k] || 0) + 1;
      if (aliveKind[k] > (peakKind[k] || 0)) peakKind[k] = aliveKind[k];
      this.once('exit', () => { alive--; aliveKind[k]--; });
    }
  }
  wt.Worker = Counted;
  process.on('exit', () => {
    process.stderr.write(`workers: started ${started}, peak alive ${peak}, started by script ${JSON.stringify(kinds)}, peak by script ${JSON.stringify(peakKind)}\n`);
  });
}
