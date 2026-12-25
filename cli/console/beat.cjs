// SPDX-License-Identifier: MIT
//
// Says every few seconds how the run is doing, so that the PC can tell a
// long test from a process that has stopped. The lines come from a thread
// of their own and go straight to the output: they keep coming when the
// main thread is blocked, and say so. ps5-vitest takes them out of the
// output (see cli/lib/watch.mjs).
//
// Loaded by start.cjs in the main thread, and as the worker's script.
"use strict";

const fs = require("node:fs");
const { Worker, isMainThread, workerData } = require("node:worker_threads");

/** Marks both ends of a line, which may land in the middle of another. */
const MARK = "\x1e";
const TEXT_BYTES = 16384;
/** Places in the shared numbers. */
const STEPS = 0; // things that happened: a test started, a file ended ...
const TICKS = 1; // seconds the main thread was there to count
const PHASE = 2; // 0 before the tests, 1 tests running, 2 after them
const LONGEST = 3; // the longest time limit of a test or hook, in seconds
const TEXT = 4; // length of the text: what is not finished, as JSON

function start(intervalMs) {
  const shared = new SharedArrayBuffer(32 + TEXT_BYTES);
  const numbers = new Int32Array(shared, 0, 8);
  const text = new Uint8Array(shared, 32);
  const worker = new Worker(__filename, { workerData: { shared, intervalMs }, execArgv: [] });
  // Without it a run is only watched less well.
  worker.on("error", () => {});
  worker.unref();
  const encoder = new TextEncoder();
  let describe = null;
  setInterval(() => {
    Atomics.add(numbers, TICKS, 1);
    if (!describe) return;
    const json = JSON.stringify(describe());
    Atomics.store(numbers, TEXT, 0);
    const { read, written } = encoder.encodeInto(json, text);
    if (read === json.length) Atomics.store(numbers, TEXT, written);
  }, 1000).unref();
  // For progress-reporter.mjs, which vitest loads by its path.
  globalThis[Symbol.for("ps5-vitest.beat")] = {
    step: () => Atomics.add(numbers, STEPS, 1),
    phase: (value) => Atomics.store(numbers, PHASE, value),
    longest: (seconds) => {
      if (seconds > Atomics.load(numbers, LONGEST)) Atomics.store(numbers, LONGEST, Math.min(seconds, 1e6));
    },
    /** `fn` returns `{ running, waiting }`; it is called once a second. */
    describe: (fn) => (describe = fn),
  };
}

function beat({ shared, intervalMs }) {
  const numbers = new Int32Array(shared, 0, 8);
  const text = new Uint8Array(shared, 32);
  const never = new Int32Array(new SharedArrayBuffer(4));
  const started = Date.now();
  let open = {};
  for (;;) {
    const cpu = process.cpuUsage();
    try {
      // A copy: TextDecoder refuses shared memory.
      const length = Atomics.load(numbers, TEXT);
      if (length) open = JSON.parse(new TextDecoder().decode(text.slice(0, length)));
    } catch {
      // Read while it was being written; the one before will do.
    }
    const line = JSON.stringify({
      s: Math.round((Date.now() - started) / 1000),
      steps: Atomics.load(numbers, STEPS),
      ticks: Atomics.load(numbers, TICKS),
      phase: Atomics.load(numbers, PHASE),
      longest: Atomics.load(numbers, LONGEST),
      cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      running: open.running ?? [],
      waiting: open.waiting ?? [],
    });
    try {
      fs.writeSync(1, `${MARK}${line}${MARK}\n`);
    } catch {
      // A full pipe, or nobody reads any more.
    }
    Atomics.wait(never, 0, 0, intervalMs);
  }
}

if (isMainThread) module.exports = { start };
else beat(workerData);
