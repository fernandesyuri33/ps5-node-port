// SPDX-License-Identifier: MIT
//
// fs-parallel.js <directory to create>
//
// Does making small files go faster from several threads? Rounds of 1, 4, 8
// and 16 worker threads; each thread makes its own directory with 300 files
// of 1.5 KiB. Everything is removed at the end. Prints one line of JSON.
"use strict";

const { Worker, isMainThread, workerData, parentPort } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");

const N = 300;

if (!isMainThread) {
  const data = Buffer.alloc(1500, 97);
  fs.mkdirSync(workerData.dir, { recursive: true });
  for (let i = 0; i < N; i++) fs.writeFileSync(path.join(workerData.dir, "f" + i), data);
  parentPort.postMessage("done");
} else {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: fs-parallel.js <directory to create>");
    process.exit(2);
  }
  (async () => {
    const out = {};
    for (const threads of [1, 4, 8, 16]) {
      const start = process.hrtime.bigint();
      await Promise.all(
        Array.from(
          { length: threads },
          (_, k) =>
            new Promise((resolve, reject) => {
              const dir = path.join(base, "t" + threads, "w" + k);
              const worker = new Worker(__filename, { workerData: { dir } });
              worker.on("message", resolve);
              worker.on("error", reject);
            }),
        ),
      );
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      out["threads_" + threads] = {
        files: threads * N,
        ms: Math.round(ms),
        files_per_s: Math.round((threads * N * 1000) / ms),
      };
    }
    const start = process.hrtime.bigint();
    fs.rmSync(base, { recursive: true });
    out.remove_all_ms = Math.round(Number(process.hrtime.bigint() - start) / 1e6);
    console.log(JSON.stringify(out));
  })();
}
