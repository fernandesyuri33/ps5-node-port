// SPDX-License-Identifier: MIT
//
// start.cjs <vitest entry> <results file> <vitest arguments ...>
//
// Runs on the console (or wherever the tests run), as the main script of
// the Node process that becomes vitest. Before handing over it gives
// os.tmpdir() a directory that exists (see tmpdir-preload.cjs), empties
// that directory as far as it can, and removes the results of the run before, so a
// results file found afterwards is this run's. It also starts the thread
// that reports how the run is doing (see beat.cjs).
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const { pathToFileURL } = require("node:url");

require("./tmpdir-preload.cjs");

const [entry, results] = process.argv.splice(2, 2);
if (!entry || !results) {
  console.error("usage: start.cjs <vitest entry> <results file> <vitest arguments ...>");
  process.exit(2);
}
if (Number(process.env.PS5_VITEST_BEAT_MS) > 0) require("./beat.cjs").start(Number(process.env.PS5_VITEST_BEAT_MS));
fs.rmSync(results, { force: true });
if (process.env.PS5_TMPDIR) {
  // What an earlier run left behind is no reason to stop this one: it can
  // belong to another user, with a mode that keeps this one out.
  for (const name of fs.readdirSync(os.tmpdir())) {
    try {
      fs.rmSync(os.tmpdir() + "/" + name, { recursive: true, force: true });
    } catch (err) {
      console.error(`start: could not remove ${name}, left by an earlier run (${err.code})`);
    }
  }
}

import(pathToFileURL(entry).href).catch((err) => {
  console.error(err);
  process.exit(70);
});
