// Second tour of Node.js on the console: what the build with OpenSSL and
// ICU adds. Nothing here starts a process, sends a signal or changes a
// priority or a limit. The key below is a throwaway made for this test.
'use strict';
const t0 = performance.now();
const results = [];
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg7NYTazfI0AQXPffm
cUULPVlrS3iE8P3nMyJ2sXTwo7ahRANCAAQ1ZG6dZbookpA4T2nS7MdSax625Nt/
5vSa3le4l8arbyARr2cvLgRDgYtdMK06exF4MmJAWzEhhYn1Z6JNDXbA
-----END PRIVATE KEY-----`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIBmTCCAT+gAwIBAgIUFD0nWw4p0vz37hIeBQAsBylALn0wCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyNDE2MTExNloXDTM2MTIyMTE2
MTExNlowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAENWRunWW6KJKQOE9p0uzHUmsetuTbf+b0mt5XuJfGq28gEa9nLy4EQ4GL
XTCtOnsReDJiQFsxIYWJ9WeiTQ12wKNvMG0wHQYDVR0OBBYEFL7bi6K3ZzTKKLr7
K3vAHUrf75g+MB8GA1UdIwQYMBaAFL7bi6K3ZzTKKLr7K3vAHUrf75g+MA8GA1Ud
EwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJbG9jYWxob3N0hwR/AAABMAoGCCqGSM49
BAMCA0gAMEUCIQDq/DKKzWOqkjHAsteFZcOPIgs0b9G1DqSNyaFHHWzXsgIgJQYK
SoRew078YL2rgS7Ic+BQ8xYNyp1pLa/nDLQhXrg=
-----END CERTIFICATE-----`;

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
    const note = await withTimeout(Promise.resolve().then(fn), 15000);
    const ms = (performance.now() - start).toFixed(0);
    results.push([name, true]);
    console.log(`ok    ${name}${note === undefined ? '' : ': ' + note} (${ms} ms)`);
  } catch (err) {
    results.push([name, false]);
    console.log(`FAIL  ${name}: ${err && err.code ? err.code + ' ' : ''}${err && err.message}`);
  }
}

async function main() {
  const v = process.versions;
  console.log(`node ${process.version}, openssl ${v.openssl}, icu ${v.icu}, unicode ${v.unicode}, cldr ${v.cldr}, tz ${v.tz}`);
  console.log(`up ${process.uptime().toFixed(3)} s when the script started, rss ${(process.memoryUsage().rss / 1048576).toFixed(0)} MiB`);
  console.log(`clock ${new Date().toISOString()}`);

  await test('globals', () => {
    const names = ['fetch', 'URL', 'TextEncoder', 'AbortController', 'structuredClone', 'crypto', 'Intl',
      'WebAssembly', 'Blob', 'BroadcastChannel', 'performance', 'queueMicrotask', 'WebSocket', 'navigator'];
    const missing = names.filter((n) => typeof globalThis[n] === 'undefined');
    if (missing.length) throw new Error('missing ' + missing.join(' '));
    return `${names.length} present, hardwareConcurrency ${navigator.hardwareConcurrency}`;
  });
  await test('hash', () => {
    const crypto = require('crypto');
    const h = crypto.createHash('sha256').update('abc').digest('hex');
    if (!h.startsWith('ba7816bf8f01cfea')) throw new Error('sha256 wrong: ' + h);
    const m = crypto.createHmac('sha1', 'k').update('abc').digest('hex');
    return `sha256 ok, hmac ${m.slice(0, 8)}, ${crypto.getHashes().length} hashes, ${crypto.getCiphers().length} ciphers`;
  });
  await test('random', () => {
    const crypto = require('crypto');
    const a = crypto.randomBytes(32), b = crypto.randomBytes(32);
    if (a.equals(b) || a.every((x) => x === 0)) throw new Error('random bytes look wrong');
    return `uuid ${crypto.randomUUID()}, int ${crypto.randomInt(1000)}`;
  });
  await test('cipher', () => {
    const crypto = require('crypto');
    const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([c.update('hello ps5'), c.final()]);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(c.getAuthTag());
    const dec = Buffer.concat([d.update(enc), d.final()]).toString();
    if (dec !== 'hello ps5') throw new Error('round trip failed');
    return 'aes-256-gcm round trip';
  });
  await test('sign and verify', () => {
    const crypto = require('crypto');
    const a = performance.now();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const sig = crypto.sign(null, Buffer.from('msg'), privateKey);
    if (!crypto.verify(null, Buffer.from('msg'), publicKey, sig)) throw new Error('verify failed');
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const s2 = crypto.sign('sha256', Buffer.from('msg'), rsa.privateKey);
    if (!crypto.verify('sha256', Buffer.from('msg'), rsa.publicKey, s2)) throw new Error('rsa verify failed');
    return `ed25519 and rsa-2048 in ${(performance.now() - a).toFixed(0)} ms`;
  });
  await test('pbkdf2 and scrypt', async () => {
    const crypto = require('crypto');
    const a = performance.now();
    const k = await new Promise((res, rej) => crypto.pbkdf2('pw', 'salt', 100000, 32, 'sha256', (e, r) => e ? rej(e) : res(r)));
    const b = performance.now();
    crypto.scryptSync('pw', 'salt', 32);
    return `pbkdf2 100k in ${(b - a).toFixed(0)} ms (${k.length} bytes), scrypt in ${(performance.now() - b).toFixed(0)} ms`;
  });
  await test('webcrypto', async () => {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('abc'));
    const hex = Buffer.from(d).toString('hex');
    if (!hex.startsWith('ba7816bf')) throw new Error('digest wrong');
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    return `subtle digest ok, key ${key.algorithm.name}`;
  });
  await test('sha256 speed', () => {
    const crypto = require('crypto');
    const buf = Buffer.alloc(64 * 1048576, 7);
    const a = performance.now();
    crypto.createHash('sha256').update(buf).digest();
    const ms = performance.now() - a;
    return `64 MiB in ${ms.toFixed(0)} ms, ${(64 / (ms / 1000)).toFixed(0)} MiB/s`;
  });
  await test('intl', () => {
    const d = new Date(Date.UTC(2026, 11, 24, 15, 30));
    const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(d);
    const num = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(1234567.891);
    const de = new Intl.NumberFormat('de-DE').format(1234567.891);
    const sorted = ['z', 'ä', 'a'].sort(new Intl.Collator('de').compare).join('');
    const plural = new Intl.PluralRules('pt-BR').select(2);
    const seg = [...new Intl.Segmenter('pt', { granularity: 'word' }).segment('olá, mundo')].length;
    if (!date.includes('dezembro')) throw new Error('no pt-BR data: ' + date);
    return `${date} | ${num} | ${de} | ${sorted} | ${plural} | ${seg} segments | ${'İ'.toLocaleLowerCase('tr')} | ${'a\u0301'.normalize('NFC').length}`;
  });
  await test('tls loopback', async () => {
    const tls = require('tls');
    const server = tls.createServer({ key: KEY, cert: CERT }, (s) => s.pipe(s));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const a = performance.now();
    const reply = await new Promise((res, rej) => {
      const c = tls.connect({ port, host: '127.0.0.1', ca: CERT, servername: 'localhost' }, () => c.write('ping'));
      c.on('data', (b) => { res(`${b} over ${c.getProtocol()} ${c.getCipher().name}`); c.end(); });
      c.on('error', rej);
    });
    server.close();
    return `${reply}, ${(performance.now() - a).toFixed(0)} ms`;
  });
  await test('https loopback', async () => {
    const https = require('https');
    const server = https.createServer({ key: KEY, cert: CERT }, (req, res) => res.end('secure ' + req.url));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const body = await new Promise((res, rej) => {
      https.get({ port, host: '127.0.0.1', path: '/x', ca: CERT, servername: 'localhost' }, (r) => {
        let s = ''; r.on('data', (c) => s += c); r.on('end', () => res(s));
      }).on('error', rej);
    });
    server.close();
    if (body !== 'secure /x') throw new Error('body ' + body);
    return body;
  });
  await test('https to the internet', async () => {
    const tls = require('tls');
    const a = performance.now();
    const r = await fetch('https://example.com/', { signal: AbortSignal.timeout(12000) });
    const text = await r.text();
    return `status ${r.status}, ${text.length} bytes, ${(performance.now() - a).toFixed(0)} ms, ${tls.rootCertificates.length} bundled roots`;
  });

  const ok = results.filter((r) => r[1]).length;
  console.log(`done: ${ok} of ${results.length} ok, total ${(performance.now() - t0).toFixed(0)} ms`);
  const failed = results.filter((r) => !r[1]).map((r) => r[0]);
  if (failed.length) console.log('failed: ' + failed.join(', '));
}

const guard = setTimeout(() => { console.log('guard: 90 s passed, leaving'); process.exit(3); }, 90000);
main().catch((e) => { console.log('main threw: ' + (e && e.stack)); process.exitCode = 2; })
  .finally(() => clearTimeout(guard));
