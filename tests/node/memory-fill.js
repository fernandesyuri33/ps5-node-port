'use strict';
// How much memory can this process really use? Allocates buffers of
// 64 MiB, writes to every byte of each and keeps them all, up to the
// amount asked for, then checks that every buffer still holds what was
// written.
//
//   node memory-fill.js [MiB]      default 1024
//
// Stops at the first allocation the system refuses and says how far it
// got. Run it with growing amounts, one run each, and stay well below the
// memory the machine has free: the point is to find a per-process limit,
// not to exhaust the machine.

const want = Number(process.argv[2] || 1024);
const chunk = 64;
const held = [];
const start = performance.now();
let got = 0;

try {
  while (got + chunk <= want) {
    const buffer = Buffer.alloc(chunk * 1024 * 1024);
    buffer.fill(held.length + 1);
    held.push(buffer);
    got += chunk;
    if (got % 256 === 0) {
      console.log(`${got} MiB written, ${Math.round(performance.now() - start)} ms, ` +
                  `rss ${Math.round(process.memoryUsage().rss / 1048576)} MiB`);
    }
  }
} catch (error) {
  console.log(`refused after ${got} MiB: ${error.message}`);
}

let intact = 0;
for (let i = 0; i < held.length; i++) {
  const b = held[i];
  if (b[0] === i + 1 && b[b.length >> 1] === i + 1 && b[b.length - 1] === i + 1) intact++;
}
console.log(`held ${got} of ${want} MiB in ${held.length} buffers, intact: ${intact}`);
process.exitCode = got === want && intact === held.length ? 0 : 1;
