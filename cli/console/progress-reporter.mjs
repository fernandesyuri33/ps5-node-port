// SPDX-License-Identifier: MIT
// A vitest reporter that prints nothing: it tells beat.cjs when a test
// file or a test starts or ends, which files are not finished, and which
// modules vite has been asked for and has not delivered.
const beat = globalThis[Symbol.for('ps5-vitest.beat')];

/** Enough to see what a stopped run has in common. */
const NAMES = 40;

export default class ProgressReporter {
  running = new Set();

  onInit(vitest) {
    const all = [vitest, ...(vitest.projects ?? [])];
    for (const { config } of all) this.limits(config);
    beat?.describe(() => ({ running: [...this.running].slice(0, NAMES), waiting: this.waiting(all) }));
  }

  /** From a private field of vite: an empty list when it is not there. */
  waiting(all) {
    const urls = new Set();
    for (const { vite } of all) {
      for (const environment of Object.values(vite?.environments ?? {})) {
        const pending = environment._pendingRequests;
        if (pending instanceof Map) for (const url of pending.keys()) urls.add(url);
      }
    }
    return [...urls].slice(0, NAMES);
  }

  /** A time limit of 0 means none: nothing can be told from silence then. */
  limits(options) {
    for (const ms of [options?.testTimeout, options?.hookTimeout, options?.timeout]) {
      if (typeof ms === 'number') beat?.longest(ms > 0 ? Math.ceil(ms / 1000) : 1e6);
    }
  }

  onTestRunStart() {
    beat?.phase(1);
    beat?.step();
  }

  onTestModuleQueued(module) {
    this.running.add(module.relativeModuleId ?? module.moduleId);
    beat?.step();
  }

  onTestModuleCollected() {
    beat?.step();
  }

  onTestModuleStart() {
    beat?.step();
  }

  onTestModuleEnd(module) {
    this.running.delete(module.relativeModuleId ?? module.moduleId);
    beat?.step();
  }

  onTestCaseReady(test) {
    this.limits(test.options);
    beat?.step();
  }

  onTestCaseResult() {
    beat?.step();
  }

  onHookStart() {
    beat?.step();
  }

  onHookEnd() {
    beat?.step();
  }

  onUserConsoleLog() {
    beat?.step();
  }

  onTestRunEnd() {
    beat?.phase(2);
    beat?.step();
  }
}
