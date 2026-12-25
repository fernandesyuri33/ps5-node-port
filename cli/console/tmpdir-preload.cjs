// SPDX-License-Identifier: MIT
//
// Preload (--require) that makes os.tmpdir() answer PS5_TMPDIR, or
// /data/ps5-node/tmp when that is not set, and gives os.homedir() a
// directory where there is none.
//
// The console has no /tmp, and Node ignores TMPDIR there: a payload runs
// with a real user id of 1 and an effective one of 0, which Node takes
// for a set-uid program, and for those it does not trust the
// environment. Until the port's Node stops applying that rule on the
// console, this gives tests a directory that exists.
//
// vitest's test threads do not get the --require Node was started with:
// vitest hands each one its own option list. Pass this file to them
// with vitest's `--execArgv=--require=<this file>`, or through
// `test.execArgv` in the vitest config. ps5-vitest does the first.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const { syncBuiltinESMExports } = require("node:module");

const dir = process.env.PS5_TMPDIR || "/data/ps5-node/tmp";
fs.mkdirSync(dir, { recursive: true });
os.tmpdir = () => dir;

// The console has no home directory either: os.homedir() throws there,
// and libraries that look for a settings file in it reject with that
// error, outside any test. An empty directory is what a PC without
// those files looks like.
let home = null;
try {
  home = os.homedir();
} catch {
  home = dir + "-home";
  fs.mkdirSync(home, { recursive: true });
  os.homedir = () => home;
}
if (!process.env.HOME) process.env.HOME = home;
syncBuiltinESMExports();
