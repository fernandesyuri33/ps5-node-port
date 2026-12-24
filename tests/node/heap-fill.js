// SPDX-License-Identifier: MIT
//
// Fills the JavaScript heap with small objects and keeps them, to see how
// much heap one thread can hold. V8 without pointer compression asks the
// system for every 256 KiB heap page separately, so this also shows how
// many separate mappings the console accepts.
//
//   node --max-old-space-size=4096 heap-fill.js [MiB]
//
// Exit 0 when the heap reached the size asked for and the contents are
// intact. When the system refuses memory V8 ends the process itself.
'use strict';

const target = Number(process.argv[2] || 256);
const kept = [];
const start = Date.now();
let next = 64;
let made = 0;

function heapMiB() {
  return process.memoryUsage().heapUsed / 1048576;
}

while (heapMiB() < target) {
  const chunk = new Array(4096);
  for (let i = 0; i < chunk.length; i++) {
    chunk[i] = new Array(120).fill(made++);
  }
  kept.push(chunk);
  if (heapMiB() >= next) {
    const usage = process.memoryUsage();
    console.log(`heap ${Math.round(usage.heapUsed / 1048576)} MiB used, ` +
                `${Math.round(usage.heapTotal / 1048576)} MiB total, ` +
                `${Date.now() - start} ms`);
    next += 64;
  }
}

let wrong = 0;
let expected = 0;
for (const chunk of kept) {
  for (const array of chunk) {
    if (array[0] !== expected || array[119] !== expected) wrong++;
    expected++;
  }
}
console.log(`${made} arrays kept, ${wrong} wrong, heap ` +
            `${Math.round(heapMiB())} MiB, ${Date.now() - start} ms`);
process.exit(wrong === 0 ? 0 : 1);
