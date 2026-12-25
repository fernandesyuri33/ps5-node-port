// SPDX-License-Identifier: MIT
// One run on the console at a time, among the users of this tool on
// this PC: two test runs there at once make both slow.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './util.mjs';

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Takes the lock file, waiting up to `waitSeconds` for another run to
 * finish. A lock whose process is gone is taken over. Returns a function
 * that releases it; the lock also goes when this process exits.
 */
export async function acquireLock(file, { waitSeconds, log }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + waitSeconds * 1000;
  let told = false;
  for (;;) {
    try {
      fs.writeFileSync(file, `${process.pid}\n${process.cwd()}\n`, { flag: 'wx' });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let holder = '';
    try {
      holder = fs.readFileSync(file, 'utf8');
    } catch {
      continue; // released between the two calls
    }
    const pid = Number(holder.split('\n')[0]);
    if (!(pid > 0) || !alive(pid)) {
      fs.rmSync(file, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      throw new UserError(`another ps5-vitest run (process ${pid}) still holds the console after ${waitSeconds} s`, 3);
    }
    if (!told) log(`waiting for another ps5-vitest run to finish (process ${pid}, started in ${holder.split('\n')[1] || '?'})`);
    told = true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (Number(fs.readFileSync(file, 'utf8').split('\n')[0]) === process.pid) fs.rmSync(file, { force: true });
    } catch {
      // already gone
    }
  };
  process.once('exit', release);
  return release;
}
