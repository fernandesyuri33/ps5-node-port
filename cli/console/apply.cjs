// SPDX-License-Identifier: MIT
//
// apply.cjs <root> <archive.tar.gz> <delete list> <state id>
//
// Runs on the console (or wherever the tests run). Brings the directory
// <root> up to date in one go: removes the files named in <delete list>
// (one path per line, relative to <root>), unpacks <archive.tar.gz> over
// what is there, and records <state id>. The archive's last entry is the
// new .ps5-vitest/state.json, so a run that dies half way leaves the old
// state, and the PC sends the difference again.
//
// Deletes nothing outside <root>, and only the paths it is given: those
// are files this tool sent earlier. Directories left empty are removed.
//
// Next to this file there has to be unpack.cjs, a copy of tools/unpack.js
// of this repository. Both end in .cjs because the directory they are
// sent to can hold a package.json with "type": "module".
//
// Prints one line of JSON. Exit code: 0 done, 1 failed, 2 bad usage.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { unpack } = require("./unpack.cjs");

const [rootArg, archive, deleteList, stateId] = process.argv.slice(2);
if (!rootArg || !archive || !deleteList || !stateId || process.argv.length !== 6) {
  console.error("usage: apply.cjs <root> <archive.tar.gz> <delete list> <state id>");
  process.exit(2);
}
const root = path.resolve(rootArg);
const idFile = path.join(root, ".ps5-vitest", "state.id");

fs.mkdirSync(path.dirname(idFile), { recursive: true });
fs.rmSync(idFile, { force: true });

let removed = 0;
const emptied = new Set();
for (const line of fs.readFileSync(deleteList, "utf8").split("\n")) {
  if (line === "") continue;
  const full = path.resolve(root, line);
  if (path.isAbsolute(line) || !full.startsWith(root + path.sep)) {
    console.error("apply: path outside the root in the delete list: " + line);
    process.exit(1);
  }
  try {
    fs.unlinkSync(full);
    removed++;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  emptied.add(path.dirname(full));
}
// Deepest first, so a parent emptied by its children goes too.
for (const start of [...emptied].sort((a, b) => b.length - a.length)) {
  for (let dir = start; dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
    try {
      fs.rmdirSync(dir);
    } catch {
      break; // not empty, or already gone
    }
  }
}

unpack(archive, root, (done) => {
  fs.writeFileSync(idFile, stateId);
  fs.rmSync(archive, { force: true });
  fs.rmSync(deleteList, { force: true });
  console.log(JSON.stringify({ applied: true, removed, files: done.files, bytes: done.bytes, ms: done.ms }));
});
