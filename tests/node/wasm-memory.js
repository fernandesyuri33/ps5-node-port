// How much address space WebAssembly memories take, and whether one that
// is not shared still grows past what was reserved for it.
//
// On the console a process has one window of about 6.8 GiB for all it
// maps, and a memory reserves its whole maximum there (no trap handler in
// this build). Twelve small memories that each declare a 4 GiB maximum
// are created and kept; then three shared memories of 1 GiB and eight
// worker threads have to fit next to them.
'use strict';
const { Worker } = require('node:worker_threads');

const PAGE = 65536;
const out = (name, value) => console.log(`${name}: ${value}`);

function tryNew(descriptor) {
  try {
    return new WebAssembly.Memory(descriptor);
  } catch (e) {
    return e;
  }
}

// 1. Small memories with a large declared maximum.
const small = [];
for (let i = 0; i < 12; i++) {
  const m = tryNew(i % 2 ? { initial: 1, maximum: 65536 } : { initial: 1 });
  if (m instanceof Error) break;
  new Uint8Array(m.buffer)[0] = 100 + i;
  small.push(m);
}
out('small memories created', `${small.length} of 12`);

// 2. One of them grows far past its initial size, page by page at first,
// then in large steps; the bytes written before have to survive.
const g = small[0];
let growOk = true;
const t0 = Date.now();
try {
  for (let i = 0; i < 64; i++) g.grow(1);
  new Uint8Array(g.buffer)[64 * PAGE] = 7;
  while (g.buffer.byteLength < 96 * 1024 * 1024) g.grow(128);
  const view = new Uint8Array(g.buffer);
  view[view.length - 1] = 9;
  growOk = view[0] === 100 && view[64 * PAGE] === 7 && view[view.length - 1] === 9;
} catch (e) {
  growOk = false;
  out('grow error', e.message);
}
out('grown to', `${g.buffer.byteLength / 1048576} MiB in ${Date.now() - t0} ms, contents kept: ${growOk}`);

// 3. Shared memories of 1 GiB next to them.
const shared = [];
for (let i = 0; i < 3; i++) {
  const m = tryNew({ initial: 16, maximum: 16384, shared: true });
  if (m instanceof Error) {
    out('shared memory refused', `${m.name}: ${m.message}`);
    break;
  }
  shared.push(m);
}
out('shared 1 GiB memories created', `${shared.length} of 3`);

// 4. Worker threads next to all of that. Skipped when step 3 already did
// not fit: a worker that cannot reserve its code range ends the process.
if (shared.length < 3) {
  out('worker threads', 'skipped, the shared memories did not fit');
} else {
  const want = 8;
  let online = 0;
  const workers = [];
  for (let i = 0; i < want; i++) {
    const w = new Worker(
      'require("node:worker_threads").parentPort.once("message", () => {})',
      { eval: true });
    w.once('online', () => {
      if (++online === want) {
        out('worker threads online', `${online} of ${want}`);
        out('first bytes still there',
            small.every((m, i) => new Uint8Array(m.buffer)[0] === 100 + i));
        for (const x of workers) x.postMessage(0);
      }
    });
    workers.push(w);
  }
}
