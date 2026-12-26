// SPDX-License-Identifier: MIT
// Is the console there? One knock on the daemon's port tells: a console
// in rest mode refuses at once, one without power says nothing at all.
// The daemon does not survive a restart of the console, so when only the
// daemon is missing it is sent again, as `make deploy` of ps5-worker does.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { acquireLock } from './lock.mjs';

/** Long enough for a second try of the network after a lost packet. */
export const KNOCK_MS = 2500;
const START_MS = 15000;

/** Whether something listens there: "open", "refused" or "silent". */
export function knock(host, port, timeoutMs = KNOCK_MS) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (answer) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => done('silent'), timeoutMs);
    socket.once('connect', () => done('open'));
    socket.on('error', (error) => done(error.code === 'ECONNREFUSED' ? 'refused' : 'silent'));
  });
}

/** Sends a program to the ELF loader, which starts it. False when no loader listens. */
function sendToLoader(host, port, elf) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let timer = setTimeout(() => done(false), KNOCK_MS);
    const done = (sent) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(sent);
    };
    socket.once('connect', () => {
      clearTimeout(timer);
      timer = setTimeout(() => done(false), START_MS);
      // What the program prints would come back here for as long as it runs.
      socket.end(elf, () => {
        clearTimeout(timer);
        timer = setTimeout(() => done(true), 1000);
      });
      socket.resume();
      socket.on('close', () => done(true));
    });
    socket.on('error', () => done(false));
  });
}

/**
 * Starts the daemon on a console that has its ELF loader open but no
 * daemon. One process of this PC does it; the others wait and find it
 * there. Returns whether the daemon answers now.
 */
export async function startDaemon({ host, port, loaderPort, elf, lockFile, log }) {
  if (!fs.existsSync(elf)) return false;
  const release = await acquireLock(lockFile, { waitSeconds: 30, log: () => {} });
  try {
    if ((await knock(host, port)) === 'open') return true;
    if (!(await sendToLoader(host, loaderPort, fs.readFileSync(elf)))) return false;
    for (const deadline = Date.now() + START_MS; Date.now() < deadline; ) {
      if ((await knock(host, port)) === 'open') {
        log(`the console had no daemon; ${path.basename(elf)} was sent and started`);
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  } finally {
    release();
  }
}
