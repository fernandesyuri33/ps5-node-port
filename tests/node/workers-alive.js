// SPDX-License-Identifier: MIT
//
// workers-alive.js [how many] [code range in MiB]
//
// How many worker threads can be alive at once? Starts them one at a time,
// each idle, and prints the count after each start. With no second argument
// a worker gets the build's default code range (128 MiB in this port, 512 MiB
// in stock V8 for x64).
"use strict";

const { Worker } = require("node:worker_threads");

const max = Number(process.argv[2] || 24);
const codeMb = Number(process.argv[3] || 0);
const idle = "setInterval(() => {}, 1000); require('node:worker_threads').parentPort.postMessage(1)";

(async () => {
  const workers = [];
  for (let i = 1; i <= max; i++) {
    await new Promise((resolve, reject) => {
      const worker = new Worker(idle, {
        eval: true,
        resourceLimits: codeMb ? { codeRangeSizeMb: codeMb } : undefined,
      });
      worker.once("message", resolve);
      worker.once("error", reject);
      workers.push(worker);
    });
    console.log(`alive: ${i}  rss ${Math.round(process.memoryUsage().rss / 1048576)} MiB`);
  }
  console.log(`all ${max} started (code range ${codeMb || "default"})`);
  await Promise.all(workers.map((worker) => worker.terminate()));
  console.log("all stopped");
})().catch((err) => {
  console.log("error: " + err.message);
  process.exit(1);
});
