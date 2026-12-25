// SPDX-License-Identifier: MIT
// Tells a run that has stopped from one that is slow. The console's side
// (cli/console/beat.cjs) sends a line every few seconds with a count of
// what has happened; this side takes those lines out of the output and
// watches the count.
const BEAT = /\x1e([^\x1e\n]*)\x1e\n/g;

export class Watch {
  /** `stallSeconds` 0 turns the watch off; the lines are still taken out. */
  constructor({ stallSeconds, now = Date.now, write }) {
    this.stallSeconds = stallSeconds;
    this.now = now;
    this.write = write;
    this.pending = '';
    this.beats = [];
    this.last = null;
    this.movedAt = now();
    this.beatAt = null;
  }

  push(chunk) {
    const text = (this.pending + chunk).replace(BEAT, (_, json) => {
      this.beat(json);
      return '';
    });
    // The start of a line whose end has not come yet stays here.
    const open = text.indexOf('\x1e');
    this.pending = open < 0 ? '' : text.slice(open);
    const ready = open < 0 ? text : text.slice(0, open);
    if (ready) this.write(ready);
  }

  end() {
    if (this.pending) this.write(this.pending.replaceAll('\x1e', ''));
    this.pending = '';
  }

  beat(json) {
    let beat;
    try {
      beat = JSON.parse(json);
    } catch {
      return;
    }
    const last = this.last;
    // While tests run, only their progress counts. Before and after them
    // there is none to see, and a main thread that answers is enough.
    const moved = !last || beat.steps !== last.steps || beat.phase !== last.phase || (beat.phase !== 1 && beat.ticks !== last.ticks);
    this.beatAt = this.now();
    if (moved) this.movedAt = this.beatAt;
    this.last = beat;
    this.beats.push({ ...beat, at: this.beatAt });
    if (this.beats.length > 60) this.beats.shift();
  }

  /** Seconds without progress that this run is allowed. */
  limit() {
    if (!this.stallSeconds) return Infinity;
    // A test may take as long as its own time limit and say nothing. A
    // process that has gone silent altogether gets no such allowance.
    const silent = this.beatAt === null || this.now() - this.beatAt > this.stallSeconds * 1000;
    const longest = silent ? 0 : (this.last?.longest ?? 0);
    return Math.max(this.stallSeconds, longest + 15);
  }

  stalled() {
    return this.now() - this.movedAt > this.limit() * 1000;
  }

  /** What is known about a stall, for a person: lines of text. */
  describe() {
    const ago = (at) => Math.round((this.now() - at) / 1000);
    if (!this.last) return ['it never reported anything'];
    const lines = [];
    const since = this.beats.filter((b) => b.at >= this.movedAt);
    const first = since[0];
    const end = this.last;
    if (ago(this.beatAt) > 15) lines.push(`the whole process has been silent for ${ago(this.beatAt)} s`);
    if (first && end.s > first.s) {
      const span = end.s - first.s;
      const ticks = end.ticks - first.ticks;
      lines.push(ticks > span / 2 ? 'the main thread still answers' : ticks > 0 ? `the main thread answered ${ticks} times in ${span} s` : 'the main thread is blocked');
      lines.push(`the process used ${((end.cpuMs - first.cpuMs) / 1000).toFixed(1)} s of processor time in those ${span} s`);
    }
    if (end.waiting?.length) lines.push(`modules asked of vite and not delivered: ${end.waiting.join(', ')}`);
    if (end.running?.length) lines.push(`test files not finished: ${end.running.join(', ')}`);
    return lines;
  }
}
