// One call to child_process.spawn, once. The program named is an ELF
// built for the console; the kernel is expected to refuse it (probe 18),
// so what this shows is whether Node can fork at all and how the refusal
// comes back. No loop, no retry, no signal sent.
'use strict';
const fs = require('fs');
const cp = require('child_process');
const FILE = '/data/ps5-worker/job_exit7.elf';
const t0 = performance.now();
const at = () => `[${(performance.now() - t0).toFixed(0)} ms]`;
const guard = setTimeout(() => { console.log('guard: 20 s passed, leaving'); process.exit(3); }, 20000);

console.log(`node ${process.version}, pid ${process.pid}`);
try { fs.chmodSync(FILE, 0o755); } catch (e) { console.log('chmod: ' + e.code); }
try { console.log(`mode ${(fs.statSync(FILE).mode & 0o7777).toString(8)}`); } catch (e) { console.log('stat: ' + e.code); }

let child;
try {
  console.log(`${at()} calling spawn`);
  child = cp.spawn(FILE, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(`${at()} spawn returned, child pid ${child.pid}`);
} catch (e) {
  console.log(`${at()} spawn threw: ${e.code} ${e.message}`);
}
if (child) {
  child.on('error', (e) => console.log(`${at()} event error: ${e.code} ${e.syscall} errno ${e.errno}`));
  child.on('exit', (code, signal) => console.log(`${at()} event exit: code ${code}, signal ${signal}`));
  child.on('close', (code, signal) => console.log(`${at()} event close: code ${code}, signal ${signal}`));
  if (child.stdout) child.stdout.on('data', (b) => console.log(`${at()} child stdout: ${String(b).trim()}`));
  if (child.stderr) child.stderr.on('data', (b) => console.log(`${at()} child stderr: ${String(b).trim()}`));
}
// Is this Node still in working order afterwards?
setTimeout(async () => {
  fs.mkdirSync('/data/ps5-node/tmp', { recursive: true });
  fs.writeFileSync('/data/ps5-node/tmp/after-spawn.txt', 'ok');
  const back = fs.readFileSync('/data/ps5-node/tmp/after-spawn.txt', 'utf8');
  fs.rmSync('/data/ps5-node/tmp/after-spawn.txt');
  const { Worker } = require('worker_threads');
  const w = new Worker('require("worker_threads").parentPort.postMessage(6 * 7)', { eval: true });
  const answer = await new Promise((res, rej) => { w.on('message', res); w.on('error', rej); });
  console.log(`${at()} after: file ${back}, worker ${answer}, rss ${(process.memoryUsage().rss / 1048576).toFixed(0)} MiB`);
  clearTimeout(guard);
  console.log('done');
}, 2000);
