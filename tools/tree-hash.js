// SPDX-License-Identifier: MIT
//
// tree-hash.js <directory>
//
// Walks a directory in name order and prints one line of JSON: how many
// files and directories it holds, their total size, and one SHA-256 over
// every file's relative path and contents. Run on the PC and on the console,
// it says whether a directory arrived whole. Symbolic links and other
// special entries are counted and left out of the hash.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = process.argv[2];
if (!root || process.argv.length !== 3) {
  console.error("usage: tree-hash.js <directory>");
  process.exit(2);
}

const started = process.hrtime.bigint();
const hash = crypto.createHash("sha256");
const seen = { files: 0, directories: 0, bytes: 0, other: 0 };

function walk(dir, relative) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = relative ? relative + "/" + entry.name : entry.name;
    if (entry.isDirectory()) {
      seen.directories++;
      walk(full, rel);
    } else if (entry.isFile()) {
      const data = fs.readFileSync(full);
      hash.update(rel + "\0" + data.length + "\0");
      hash.update(data);
      seen.files++;
      seen.bytes += data.length;
    } else {
      seen.other++;
    }
  }
}

walk(path.resolve(root), "");
const ms = Number((process.hrtime.bigint() - started) / 1000000n);
console.log(JSON.stringify({ ...seen, sha256: hash.digest("hex"), ms }));
