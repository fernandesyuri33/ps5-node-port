// SPDX-License-Identifier: MIT
//
// fs-bench.js <directory to create>
//
// Where does the time go when a directory of small files is made? Creates
// 300 files of 1.5 KiB one step at a time, reads them back, writes one file
// of 32 MiB, and removes everything. Prints one line of JSON: milliseconds
// per call for each step.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const dir = process.argv[2];
if (!dir) {
  console.error("usage: fs-bench.js <directory to create>");
  process.exit(2);
}
const N = 300;
const small = Buffer.alloc(1500, 97);
const spent = { mkdir: 0n, open: 0n, write: 0n, close: 0n, stat: 0n, read: 0n, unlink: 0n, rmdir: 0n };

function timed(step, fn) {
  const start = process.hrtime.bigint();
  const result = fn();
  spent[step] += process.hrtime.bigint() - start;
  return result;
}

timed("mkdir", () => fs.mkdirSync(dir, { recursive: true }));
for (let i = 0; i < N; i++) {
  const file = path.join(dir, "f" + i);
  const fd = timed("open", () => fs.openSync(file, "w"));
  timed("write", () => fs.writeSync(fd, small));
  timed("close", () => fs.closeSync(fd));
}
for (let i = 0; i < N; i++) {
  const file = path.join(dir, "f" + i);
  timed("stat", () => fs.statSync(file));
  timed("read", () => fs.readFileSync(file));
}

const chunk = Buffer.alloc(1 << 20, 98);
const bigStart = process.hrtime.bigint();
const bigFd = fs.openSync(path.join(dir, "big"), "w");
for (let i = 0; i < 32; i++) fs.writeSync(bigFd, chunk);
fs.closeSync(bigFd);
const bigMs = Number(process.hrtime.bigint() - bigStart) / 1e6;

for (let i = 0; i < N; i++) timed("unlink", () => fs.unlinkSync(path.join(dir, "f" + i)));
fs.unlinkSync(path.join(dir, "big"));
timed("rmdir", () => fs.rmdirSync(dir));

const out = {};
for (const step of Object.keys(spent)) {
  const calls = step === "mkdir" || step === "rmdir" ? 1 : N;
  out[step + "_ms_each"] = Math.round(Number(spent[step]) / 1e4 / calls) / 100;
}
out.big_32MiB_ms = Math.round(bigMs);
out.big_MiB_per_s = Math.round(32000 / bigMs);
console.log(JSON.stringify(out));
