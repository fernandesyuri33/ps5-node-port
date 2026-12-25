// SPDX-License-Identifier: MIT
// A switch for the console's owner: while it is on, no run of this tool
// on this PC touches the console, and callers get exit code 3, the one
// they already treat as "use the PC instead".
import fs from 'node:fs';
import path from 'node:path';
import { cacheDirFor } from './config.mjs';

const pauseFile = () => path.join(path.dirname(cacheDirFor('x')), 'paused');

/** The pause in force, as `{ since, reason }`, or null. */
export function readPause() {
  let text;
  try {
    text = fs.readFileSync(pauseFile(), 'utf8');
  } catch {
    return null;
  }
  const [since = '', ...reason] = text.split('\n');
  return { since, reason: reason.join(' ').trim() };
}

/** Turns the pause on; a pause already in force keeps its date. */
export function pause(reason) {
  const current = readPause();
  fs.mkdirSync(path.dirname(pauseFile()), { recursive: true });
  fs.writeFileSync(pauseFile(), `${current?.since || new Date().toISOString()}\n${reason || current?.reason || ''}\n`);
  return readPause();
}

/** Turns the pause off. Returns whether one was in force. */
export function resume() {
  const was = readPause() !== null;
  fs.rmSync(pauseFile(), { force: true });
  return was;
}

/** One line that says a pause is in force, for a message. */
export function describePause(paused) {
  return `the console is paused on this PC since ${paused.since}${paused.reason ? ` (${paused.reason})` : ''}; "ps5-vitest resume" lifts it`;
}
