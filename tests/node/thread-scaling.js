'use strict';
// Does the same work in 1, 2 and 4 worker threads at once and prints how
// long each kind of work took per thread. If a kind of work scales, its
// time stays about the same as threads are added; if the threads are
// getting in each other's way, it grows.
//
//   node thread-scaling.js [counts]      e.g. 1,2,4 (the default)
//
// Kinds of work:
//   cpu      arithmetic only, no memory allocated
//   heap     many small JavaScript objects (V8's own heap, with collections)
//   malloc   many buffers from the C allocator, kept for a moment, released
//   compile  parse and run fresh source text (the engine's compiler)
//   files    read this script many times

const { Worker, isMainThread, parentPort, workerData } =
    require('node:worker_threads');
const fs = require('node:fs');

const kinds = {
  cpu() {
    const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));
    return fib(32);
  },
  heap() {
    let keep = [];
    let total = 0;
    for (let i = 0; i < 3e6; i++) {
      keep.push({ i, text: 'item ' + i });
      if (keep.length === 50000) {
        total += keep.length;
        keep = [];
      }
    }
    return total;
  },
  malloc() {
    let total = 0;
    for (let round = 0; round < 200; round++) {
      const held = [];
      for (let i = 0; i < 500; i++) held.push(Buffer.allocUnsafeSlow(8192));
      total += held.length;
    }
    return total;
  },
  compile() {
    let total = 0;
    for (let i = 0; i < 3000; i++) {
      const source =
          `let s = ${i}; for (let k = 0; k < 20; k++) { s += k * ${i}; } ` +
          `function f${i}(a, b) { return a + b + ${i}; } return f${i}(s, 1);`;
      total += new Function(source)();
    }
    return total;
  },
  files() {
    let total = 0;
    for (let i = 0; i < 2000; i++) total += fs.readFileSync(__filename).length;
    return total;
  },
};

if (!isMainThread) {
  // Wait until every thread of this round is ready, so the work overlaps.
  const gate = new Int32Array(workerData.gate);
  parentPort.postMessage({ ready: true });
  Atomics.wait(gate, 0, 0);
  const times = {};
  for (const [name, work] of Object.entries(kinds)) {
    const start = performance.now();
    work();
    times[name] = performance.now() - start;
  }
  parentPort.postMessage({ times });
  return;
}

function round(count) {
  return new Promise((resolve, reject) => {
    const gate = new SharedArrayBuffer(4);
    const results = [];
    let ready = 0;
    let start = 0;
    for (let i = 0; i < count; i++) {
      const worker = new Worker(__filename, { workerData: { gate } });
      worker.on('error', reject);
      worker.on('message', (message) => {
        if (message.ready) {
          if (++ready === count) {
            start = performance.now();
            Atomics.store(new Int32Array(gate), 0, 1);
            Atomics.notify(new Int32Array(gate), 0);
          }
          return;
        }
        results.push(message.times);
        if (results.length === count) {
          resolve({ results, wall: performance.now() - start });
        }
      });
    }
  });
}

(async () => {
  const counts = (process.argv[2] || '1,2,4').split(',').map(Number);
  const names = Object.keys(kinds);
  console.log(['threads', ...names, 'wall'].map((s) => s.padStart(9)).join(''));
  for (const count of counts) {
    const { results, wall } = await round(count);
    // Slowest thread for each kind of work: that is what a user waits for.
    const worst = names.map((name) =>
        Math.max(...results.map((times) => times[name])));
    console.log([count, ...worst, wall]
        .map((n, i) => (i === 0 ? String(n) : n.toFixed(0) + ' ms').padStart(9))
        .join(''));
  }
})().catch((error) => {
  console.error('FAILED', error);
  process.exitCode = 1;
});
