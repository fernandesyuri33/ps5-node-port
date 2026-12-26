// SPDX-License-Identifier: MIT
// Runs Node inside ps5-worker's application, when it is open on the
// console. An application gets far more memory and more processor cores
// than a program the daemon starts. It takes one job at a time: arguments,
// one per line, then an empty line; what Node prints comes back on the
// same connection, and the last line holds the exit code.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { UserError } from './util.mjs';

export const APP_PORT = 9079;
/** After a job the application loads itself again, with nobody on its port. */
const RELOAD_MS = 15000;
const END = /\n?\x1eps5-exit (-?\d+)\n$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result) => {
      clearTimeout(timer);
      socket.removeAllListeners();
      if (!result) {
        socket.on('error', () => {});
        socket.destroy();
      }
      resolve(result);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.once('connect', () => done(socket));
    socket.once('error', () => done(null));
  });
}

export class App {
  /** `stamp` is a file whose date says when this PC's last job there ended. */
  constructor({ host, port = APP_PORT, stamp }) {
    this.host = host;
    this.port = port;
    this.stamp = stamp;
  }

  /** How long the application may still need to come back. */
  reloading() {
    try {
      return Math.max(0, fs.statSync(this.stamp).mtimeMs + RELOAD_MS - Date.now());
    } catch {
      return 0;
    }
  }

  ended() {
    fs.mkdirSync(path.dirname(this.stamp), { recursive: true });
    fs.writeFileSync(this.stamp, '');
  }

  async connect() {
    const deadline = Date.now() + this.reloading();
    for (;;) {
      const socket = await connect(this.host, this.port, 3000);
      if (socket || Date.now() >= deadline) return socket;
      await sleep(100);
    }
  }

  /** Says whether the application is open and free. */
  async open() {
    if (!this.host) return false;
    const socket = await this.connect();
    socket?.destroy();
    return socket !== null;
  }

  /** Like `ConsoleTransport.node`, with every argument already in `args`. */
  async run(args, { timeoutSeconds, onOutput, onStart }) {
    const socket = await this.connect();
    if (!socket) throw new UserError("ps5-worker's application no longer answers on the console", 3);
    return new Promise((resolve, reject) => {
      // A console that loses its power says nothing: ask now and then.
      socket.setKeepAlive(true, 10000);
      const decoder = new TextDecoder();
      let held = '';
      let timedOut = false;
      let stopped = false;
      const timer = setTimeout(() => {
        timedOut = true;
        socket.destroy();
      }, timeoutSeconds * 1000);
      // Going away ends the job there too.
      onStart?.(() => {
        stopped = true;
        socket.destroy();
      });
      const take = (text) => {
        held += text;
        // Only the start of an ending that may still be coming stays here.
        const at = held.lastIndexOf('\x1eps5-exit');
        const partial = at < 0 ? /\x1e[^\x1e\n]{0,8}$/.exec(held)?.index ?? held.length : at;
        const ready = held.slice(0, at >= 0 && END.test(held) ? END.exec(held).index : partial);
        held = held.slice(ready.length);
        if (ready) onOutput?.(ready);
      };
      socket.on('data', (chunk) => take(decoder.decode(chunk, { stream: true })));
      socket.on('error', () => {});
      socket.on('close', () => {
        clearTimeout(timer);
        this.ended();
        const end = END.exec(held);
        if (end) return resolve({ code: Number(end[1]) & 255, timedOut: false, note: '' });
        if (held) onOutput?.(held);
        if (timedOut || stopped) return resolve({ code: timedOut ? 124 : -1, timedOut, note: '' });
        reject(new UserError("lost ps5-worker's application during the run (was it closed?)", 3));
      });
      // The application keeps the connection until it loads itself again.
      socket.on('data', () => {
        if (END.test(held)) socket.destroy();
      });
      socket.write(args.map((a) => a + '\n').join('') + '\n');
    });
  }
}
