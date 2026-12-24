// Preload: after STALL_S seconds (default 30) prints, on stderr, for the
// main thread and each worker thread that still turns its loop, what it
// is waiting for: the active resources, and where the promises that are
// still pending were created. Then the main thread ends the process
// with exit code 6. Use it when a run prints nothing and does not end:
//
//   STALL_S=40 node --require ./stall-report.cjs <script> ...
//
// A thread that is blocked without turning its loop prints nothing;
// start-log.cjs shows whether it ever had a first turn. Slows the run
// down (a stack trace per promise); a diagnostic, not for timing.
const wt = require('node:worker_threads');
const ah = require('node:async_hooks');
const fs = require('node:fs');
const S = (Number(process.env.STALL_S) || 30) - (wt.isMainThread ? 0 : 5);
const WHO = wt.isMainThread ? 'main' : `thread ${wt.threadId}`;
const live = new Map();
Error.stackTraceLimit = 12;

ah.createHook({
  init(id, type) {
    if (type !== 'PROMISE') return;
    const frames = new Error().stack.split('\n').slice(2)
      .filter((l) => !l.includes('stall-report.cjs') && !l.includes('node:internal'))
      .slice(0, 5)
      .map((l) => l.trim().replace(/^at /, '').replace(/\(?(file:\/\/)?\S*\/node_modules\//, '('));
    if (frames.length) live.set(id, frames.join(' < '));
  },
  promiseResolve(id) { live.delete(id); },
  destroy(id) { live.delete(id); },
}).enable();

setTimeout(() => {
  const places = new Map();
  for (const s of live.values()) places.set(s, (places.get(s) || 0) + 1);
  const rows = [...places.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
  fs.writeSync(2, `[stall-report ${WHO}] active ${JSON.stringify(process.getActiveResourcesInfo())}; ${live.size} pending promises from ${places.size} places\n`);
  for (const [s, n] of rows) fs.writeSync(2, `[stall-report ${WHO}] ${n}x ${s}\n`);
  if (wt.isMainThread) process.exit(6);
}, S * 1000).unref();
