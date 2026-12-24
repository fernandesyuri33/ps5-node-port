// First tour of Node.js on the console. Nothing here starts a process,
// sends a signal or changes a priority or a limit.
'use strict';
const t0 = performance.now();
const results = [];
const boot = process.uptime();

function withTimeout(promise, ms) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function test(name, fn) {
  const start = performance.now();
  try {
    const note = await withTimeout(Promise.resolve().then(fn), 8000);
    const ms = (performance.now() - start).toFixed(0);
    results.push([name, true]);
    console.log(`ok    ${name}${note === undefined ? '' : ': ' + note} (${ms} ms)`);
  } catch (err) {
    results.push([name, false]);
    console.log(`FAIL  ${name}: ${err && err.code ? err.code + ' ' : ''}${err && err.message}`);
  }
}

function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }

async function main() {
  console.log(`node ${process.version}, v8 ${process.versions.v8}, uv ${process.versions.uv}`);
  console.log(`up ${boot.toFixed(3)} s when the script started`);

  await test('process', () => {
    return `pid ${process.pid}, cwd ${process.cwd()}, execPath ${process.execPath}, argv ${process.argv.length}, env ${Object.keys(process.env).length}`;
  });
  await test('memoryUsage', () => {
    const m = process.memoryUsage();
    return `rss ${(m.rss / 1048576).toFixed(0)} MiB, heap ${(m.heapUsed / 1048576).toFixed(0)} MiB`;
  });
  await test('os', () => {
    const os = require('os');
    const out = [`cpus ${os.cpus().length}`, `total ${(os.totalmem() / 2 ** 30).toFixed(1)} GiB`,
      `free ${(os.freemem() / 2 ** 30).toFixed(1)} GiB`, os.type(), os.release(), os.endianness()];
    for (const f of ['hostname', 'userInfo', 'homedir', 'tmpdir', 'loadavg', 'uptime', 'availableParallelism']) {
      try { const v = os[f](); out.push(`${f}=${typeof v === 'object' ? JSON.stringify(v) : v}`); }
      catch (e) { out.push(`${f} throws ${e.code || e.message}`); }
    }
    return out.join(', ');
  });
  await test('timers and promises', async () => {
    const a = performance.now();
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => process.nextTick(r));
    return `50 ms timer took ${(performance.now() - a).toFixed(1)} ms`;
  });
  await test('fs sync', () => {
    const fs = require('fs');
    // A directory of this run alone: it is removed whole at the end.
    const dir = '/data/ps5-node/tour-' + process.pid + '-a';
    fs.mkdirSync(dir, { recursive: true });
    const file = dir + '/a.txt';
    fs.writeFileSync(file, 'hello\n');
    fs.appendFileSync(file, 'again\n');
    const text = fs.readFileSync(file, 'utf8');
    const st = fs.statSync(file);
    fs.renameSync(file, dir + '/b.txt');
    const names = fs.readdirSync(dir);
    fs.rmSync(dir, { recursive: true });
    if (text !== 'hello\nagain\n' || st.size !== 12 || !names.includes('b.txt') || fs.existsSync(dir)) throw new Error('mismatch');
    return `size ${st.size}, mode ${st.mode.toString(8)}`;
  });
  await test('fs promises and streams', async () => {
    const fs = require('fs');
    const { pipeline } = require('stream/promises');
    const dir = '/data/ps5-node/tour-' + process.pid + '-b';
    await fs.promises.mkdir(dir, { recursive: true });
    const big = Buffer.alloc(4 << 20, 'x');
    await fs.promises.writeFile(dir + '/big', big);
    await pipeline(fs.createReadStream(dir + '/big'), fs.createWriteStream(dir + '/copy'));
    const st = await fs.promises.stat(dir + '/copy');
    await fs.promises.rm(dir, { recursive: true });
    if (st.size !== big.length) throw new Error('size ' + st.size);
    return '4 MiB written, piped and read';
  });
  await test('zlib', async () => {
    const zlib = require('zlib');
    const { promisify } = require('util');
    const src = Buffer.from('ps5 '.repeat(100000));
    const gz = await promisify(zlib.gzip)(src);
    const back = await promisify(zlib.gunzip)(gz);
    const br = zlib.brotliCompressSync(src);
    if (!back.equals(src) || !zlib.brotliDecompressSync(br).equals(src)) throw new Error('mismatch');
    return `${src.length} -> gzip ${gz.length}, brotli ${br.length}`;
  });
  await test('net loopback', async () => {
    const net = require('net');
    const server = net.createServer((sock) => sock.pipe(sock));
    await new Promise((res, rej) => server.once('error', rej).listen(0, '127.0.0.1', res));
    const port = server.address().port;
    const reply = await new Promise((res, rej) => {
      const c = net.connect(port, '127.0.0.1', () => c.write('ping'));
      c.on('data', (d) => { res(String(d)); c.end(); });
      c.on('error', rej);
    });
    await new Promise((r) => server.close(r));
    if (reply !== 'ping') throw new Error('got ' + reply);
    return `echo on port ${port}`;
  });
  await test('http loopback and fetch', async () => {
    const http = require('http');
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ url: req.url, method: req.method }));
    });
    await new Promise((res, rej) => server.once('error', rej).listen(0, '127.0.0.1', res));
    const port = server.address().port;
    const body = await new Promise((res, rej) => {
      http.get(`http://127.0.0.1:${port}/a`, (r) => {
        let s = ''; r.on('data', (d) => (s += d)); r.on('end', () => res(s));
      }).on('error', rej);
    });
    const viaFetch = await (await fetch(`http://127.0.0.1:${port}/b`, { method: 'POST', body: 'x' })).json();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    if (JSON.parse(body).url !== '/a' || viaFetch.method !== 'POST') throw new Error('mismatch');
    return 'http.get and fetch';
  });
  await test('dns lookup localhost', async () => {
    const dns = require('dns');
    const r = await dns.promises.lookup('localhost');
    return JSON.stringify(r);
  });
  await test('worker thread', async () => {
    const { Worker } = require('worker_threads');
    const w = new Worker(`
      const { parentPort, workerData } = require('worker_threads');
      function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
      parentPort.postMessage(fib(workerData));`, { eval: true, workerData: 27 });
    const v = await new Promise((res, rej) => { w.once('message', res); w.once('error', rej); });
    await w.terminate();
    if (v !== 196418) throw new Error('got ' + v);
    return 'fib(27) in a worker';
  });
  await test('webassembly', async () => {
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);
    const { instance } = await WebAssembly.instantiate(bytes);
    return 'add(40, 2) = ' + instance.exports.add(40, 2);
  });
  await test('esm dynamic import', async () => {
    const m = await import('data:text/javascript,export const x = 6 * 7;');
    const p = await import('node:path');
    return `x = ${m.x}, path.sep "${p.sep}"`;
  });
  await test('globals', () => {
    const out = [];
    out.push('structuredClone ' + (structuredClone(new Map([[1, 2]])).get(1) === 2));
    out.push('URL ' + new URL('http://a/b?c=1').searchParams.get('c'));
    out.push('TextDecoder ' + new TextDecoder().decode(new TextEncoder().encode('ok')));
    out.push('Intl ' + typeof Intl);
    out.push('crypto ' + typeof globalThis.crypto);
    out.push('AbortController ' + typeof AbortController);
    return out.join(', ');
  });
  await test('crypto module', () => {
    const c = require('crypto');
    return 'sha256 ' + c.createHash('sha256').update('a').digest('hex').slice(0, 8);
  });
  await test('cpu: fib(35)', () => {
    const a = performance.now();
    const v = fib(35);
    return `${v} in ${(performance.now() - a).toFixed(0)} ms`;
  });
  await test('cpu: sort 1e6 numbers', () => {
    let s = 12345;
    const arr = new Float64Array(1e6);
    for (let i = 0; i < arr.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; arr[i] = s; }
    const a = performance.now();
    arr.sort();
    return `${(performance.now() - a).toFixed(0)} ms`;
  });
  await test('cpu: JSON round trip', () => {
    const obj = Array.from({ length: 100000 }, (_, i) => ({ id: i, name: 'item' + i, tags: ['a', 'b'], n: i * 1.5 }));
    const a = performance.now();
    const text = JSON.stringify(obj);
    const back = JSON.parse(text);
    return `${(text.length / 1048576).toFixed(1)} MiB, ${back.length} items, ${(performance.now() - a).toFixed(0)} ms`;
  });

  const failed = results.filter((r) => !r[1]).map((r) => r[0]);
  console.log(`done: ${results.length - failed.length} of ${results.length} ok, total ${(performance.now() - t0).toFixed(0)} ms`);
  if (failed.length) console.log('failed: ' + failed.join(', '));
}

const guard = setTimeout(() => { console.log('guard: still running after 60 s, leaving'); process.exit(3); }, 60000);
main().catch((e) => { console.log('main failed: ' + (e && e.stack)); process.exitCode = 2; })
  .finally(() => { clearTimeout(guard); });
