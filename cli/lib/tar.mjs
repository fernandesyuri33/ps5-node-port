// SPDX-License-Identifier: MIT
// Writes a .tar.gz with Node alone, in the form ../../tools/unpack.js
// reads: regular files only, GNU long-name records for long paths.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { once } from 'node:events';

const BLOCK = 512;

function header(name, size, type) {
  const block = Buffer.alloc(BLOCK);
  const put = (text, at, length) => block.write(text, at, length, 'utf8');
  const octal = (value, at, length) => put(value.toString(8).padStart(length - 1, '0'), at, length - 1);
  (Buffer.isBuffer(name) ? name : Buffer.from(name, 'utf8')).copy(block, 0, 0, 100);
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  block.fill(0x20, 148, 156);
  put(type, 156, 1);
  put('ustar', 257, 6);
  put('00', 263, 2);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return block;
}

function padding(size) {
  const rest = size % BLOCK;
  return rest === 0 ? Buffer.alloc(0) : Buffer.alloc(BLOCK - rest);
}

/**
 * Writes `entries` (`{ name, abs }` or `{ name, data }`) to `outPath`.
 * Names use forward slashes and are relative.
 */
export async function writeTarGz(outPath, entries) {
  const gzip = zlib.createGzip({ level: 6 });
  const out = fs.createWriteStream(outPath);
  gzip.pipe(out);
  const write = async (buffer) => {
    if (buffer.length && !gzip.write(buffer)) await once(gzip, 'drain');
  };
  for (const entry of entries) {
    const data = entry.data ?? fs.readFileSync(entry.abs);
    const name = Buffer.from(entry.name, 'utf8');
    if (name.length > 100) {
      const long = Buffer.concat([name, Buffer.alloc(1)]);
      await write(header('././@LongLink', long.length, 'L'));
      await write(long);
      await write(padding(long.length));
    }
    await write(header(name, data.length, '0'));
    await write(data);
    await write(padding(data.length));
  }
  await write(Buffer.alloc(BLOCK * 2));
  gzip.end();
  await once(out, 'finish');
}
