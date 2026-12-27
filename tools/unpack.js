// SPDX-License-Identifier: MIT
//
// unpack.js <archive.tar | archive.tar.gz> <destination directory>
//
// Unpacks a tar archive with nothing but Node itself. On the console this is
// how a whole directory arrives: packed on the PC, sent as one file, unpacked
// here. Sending 70,000 files one request at a time is not an option.
//
// Only regular files and directories are created. The console's /data does
// not take symbolic links, so symbolic links (and anything else that is not a
// file or a directory) are skipped and counted, and the first few are named.
// To get the files behind the links instead, pack with `tar -h`. A hard link
// becomes a copy of the file it names. An entry whose path would land outside
// the destination stops the run.
//
// Prints one line of JSON with what was done and how long it took.
// Another script can use it too: require("./unpack.js").unpack(archive,
// destination, callback).
// Exit code: 0 done, 1 bad archive or unsafe path, 2 bad usage.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const BLOCK = 512;

function fail(message) {
  console.error("unpack: " + message);
  process.exit(1);
}

/** Text of a header field: up to the first NUL. */
function field(header, start, length) {
  let end = start;
  while (end < start + length && header[end] !== 0) end++;
  return header.toString("utf8", start, end);
}

/** A number field: octal text, or base-256 when the top bit is set. */
function number(header, start, length) {
  if (header[start] & 0x80) {
    let value = 0;
    for (let i = start + 1; i < start + length; i++) value = value * 256 + header[i];
    return value;
  }
  const text = field(header, start, length).trim();
  return text === "" ? 0 : parseInt(text, 8);
}

function checksumOk(header) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
  return sum === number(header, 148, 8);
}

/** The records of a pax extended header: "<length> <key>=<value>\n". */
function paxRecords(data) {
  const records = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space < 0) break;
    const length = parseInt(data.toString("latin1", at, space), 10);
    if (!(length > 0)) break;
    const record = data.toString("utf8", space + 1, at + length - 1);
    const eq = record.indexOf("=");
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return records;
}

/**
 * Runs `write`, which creates or overwrites the file `full`. A file of
 * another user that cannot be written is removed first: on the console,
 * programs of the daemon and ps5-worker's application are two users, and
 * neither may write over the other's files.
 */
function replacing(full, write) {
  try {
    return write();
  } catch (err) {
    if (err.code !== "EACCES") throw err;
    fs.unlinkSync(full);
    return write();
  }
}

/**
 * Unpacks `archive` into `destArg` and calls `onDone` with the counts.
 * A bad archive or an unsafe path ends the process with code 1.
 */
function unpack(archive, destArg, onDone) {
  const dest = path.resolve(destArg);
  const started = process.hrtime.bigint();
  const done = { files: 0, directories: 0, bytes: 0, hardLinksCopied: 0, skipped: 0, skippedNames: [] };

  const madeDirs = new Set();
  function makeDir(dir) {
    if (madeDirs.has(dir)) return;
    fs.mkdirSync(dir, { recursive: true });
    madeDirs.add(dir);
  }
  makeDir(dest);

  /** Where an entry goes, or stop: nothing is written outside the destination. */
  function target(name) {
    const full = path.resolve(dest, name);
    if (name.startsWith("/") || (full !== dest && !full.startsWith(dest + path.sep))) {
      fail(`entry outside the destination: ${name}`);
    }
    return full;
  }

  // Parser state. `carry` holds bytes of a header or of a small in-memory
  // entry (a long-name record) that is still incomplete.
  let carry = [];
  let carried = 0;
  let need = BLOCK; // bytes wanted before the next step
  let mode = "header"; // header | file | meta | skip | padding | end
  let fd = -1;
  let left = 0; // bytes left of the current entry's data
  let pad = 0;
  let metaKind = "";
  let nextName = null; // from a GNU long-name record or a pax header
  let nextSize = null;
  let nextLink = null;
  let zeroBlocks = 0;

  function takeCarried() {
    const all = carry.length === 1 ? carry[0] : Buffer.concat(carry, carried);
    carry = [];
    carried = 0;
    return all;
  }

  function header(block) {
    if (block.every((byte) => byte === 0)) {
      if (++zeroBlocks === 2) mode = "end";
      return;
    }
    zeroBlocks = 0;
    if (!checksumOk(block)) fail("bad header checksum; is this a tar archive?");

    const type = String.fromCharCode(block[156] || 0x30);
    let size = number(block, 124, 12);
    let name = field(block, 0, 100);
    const prefix = field(block, 257, 5) === "ustar" ? field(block, 345, 155) : "";
    if (prefix) name = prefix + "/" + name;

    if (type === "L" || type === "x" || type === "K" || type === "g") {
      // A record about the entry that follows (or about all of them, for g).
      metaKind = type;
      mode = size > 0 ? "meta" : "header";
      need = size;
      pad = (BLOCK - (size % BLOCK)) % BLOCK;
      return;
    }
    const link = nextLink !== null ? nextLink : field(block, 157, 100);
    if (nextName !== null) name = nextName;
    if (nextSize !== null) size = nextSize;
    nextName = null;
    nextSize = null;
    nextLink = null;
    pad = (BLOCK - (size % BLOCK)) % BLOCK;

    if (type === "5") {
      makeDir(target(name));
      done.directories++;
    } else if (type === "0" || type === "7") {
      const full = target(name);
      makeDir(path.dirname(full));
      const fileMode = (number(block, 100, 8) & 0o777) || 0o644;
      fd = replacing(full, () => fs.openSync(full, "w", fileMode));
      done.files++;
      left = size;
      if (size > 0) {
        mode = "file";
        return;
      }
      fs.closeSync(fd);
      fd = -1;
    } else if (type === "1") {
      // Hard link to a file earlier in the archive: the same bytes again.
      const full = target(name);
      makeDir(path.dirname(full));
      replacing(full, () => fs.copyFileSync(target(link), full));
      done.hardLinksCopied++;
    } else {
      // Symbolic link, device, pipe: not created.
      done.skipped++;
      if (done.skippedNames.length < 10) done.skippedNames.push(name);
      if (type === "2") size = 0;
      left = size;
      pad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (size > 0) {
        mode = "skip";
        return;
      }
    }
    mode = "header";
    need = BLOCK;
  }

  function meta(data) {
    if (metaKind === "L") {
      nextName = field(data, 0, data.length);
    } else if (metaKind === "K") {
      nextLink = field(data, 0, data.length);
    } else if (metaKind === "x") {
      const records = paxRecords(data);
      if (records.path !== undefined) nextName = records.path;
      if (records.linkpath !== undefined) nextLink = records.linkpath;
      if (records.size !== undefined) nextSize = parseInt(records.size, 10);
    }
    mode = pad > 0 ? "padding" : "header";
    need = pad > 0 ? pad : BLOCK;
  }

  function feed(chunk) {
    let at = 0;
    while (at < chunk.length && mode !== "end") {
      if (mode === "file" || mode === "skip") {
        const take = Math.min(left, chunk.length - at);
        if (mode === "file") {
          let wrote = 0;
          while (wrote < take) wrote += fs.writeSync(fd, chunk, at + wrote, take - wrote);
          done.bytes += take;
        }
        at += take;
        left -= take;
        if (left === 0) {
          if (fd >= 0) fs.closeSync(fd);
          fd = -1;
          mode = pad > 0 ? "padding" : "header";
          need = pad > 0 ? pad : BLOCK;
        }
        continue;
      }
      // header, meta, padding: collect `need` bytes first.
      const take = Math.min(need - carried, chunk.length - at);
      carry.push(chunk.subarray(at, at + take));
      carried += take;
      at += take;
      if (carried < need) return;
      const data = takeCarried();
      if (mode === "header") {
        header(data);
      } else if (mode === "meta") {
        meta(data);
      } else {
        mode = "header";
        need = BLOCK;
      }
    }
  }

  function finish() {
    if (mode !== "end" && !(mode === "header" && carried === 0)) fail("the archive ends in the middle of an entry");
    const ms = Number((process.hrtime.bigint() - started) / 1000000n);
    onDone({
      ...done,
      ms,
      files_per_second: ms > 0 ? Math.round((done.files * 1000) / ms) : null,
      mib_per_second: ms > 0 ? Math.round((done.bytes / 1048576 / ms) * 10000) / 10 : null,
    });
  }

  const input = fs.createReadStream(archive, { highWaterMark: 1 << 20 });
  input.on("error", (err) => fail(`cannot read ${archive}: ${err.message}`));
  let source = input;
  if (/\.(tgz|gz)$/.test(archive)) {
    source = input.pipe(zlib.createGunzip({ chunkSize: 1 << 20 }));
    source.on("error", (err) => fail(`cannot decompress ${archive}: ${err.message}`));
  }
  source.on("data", (chunk) => {
    try {
      feed(chunk);
    } catch (err) {
      fail(err.message);
    }
  });
  source.on("end", finish);
}

function main() {
  const [archive, destArg] = process.argv.slice(2);
  if (!archive || !destArg || process.argv.length !== 4) {
    console.error("usage: unpack.js <archive.tar | archive.tar.gz> <destination directory>");
    process.exit(2);
  }
  unpack(archive, destArg, (done) => console.log(JSON.stringify(done)));
}

if (require.main === module) main();
module.exports = { unpack };
