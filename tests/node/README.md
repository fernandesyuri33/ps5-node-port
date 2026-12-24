# Node.js on the console

`tour.js` is a first tour of Node on the console: 18 short checks, one
line each, with a 60 second guard. Its file checks work in directories
named after the process and remove them at the end. `crypto-tour.js` is a second one, 12
checks for what OpenSSL and ICU add: hashes, ciphers, signatures, key
derivation, WebCrypto, `Intl`, TLS and HTTPS. Neither starts a process
or sends a signal. `tour-result.txt` and `crypto-tour-result.txt` are
their outputs on the console, each run once.

## How a Node payload gets its arguments

A payload is started with no arguments and no environment. The patched
`node_main.cc` reads them from a text file on the console: one argument
per line, in order, the script path included. It looks in two places:

1. **The file of this job alone.** The ps5-worker daemon (0.8.0 or
   later) can run an ELF that is stored on the console and hand it
   arguments (`ps5ctl.py run`, or `remote_elf` and `args` in its MCP
   tool). A job's standard output is the daemon's connection to the ELF
   loader, so the daemon writes the arguments to
   `/data/ps5-worker/jobs/<port>.args`, named after the port of its end
   of that connection, before the job starts, and removes the file when
   the job ends. The launcher calls `getpeername` on descriptor 1 and
   opens that file. Several Node jobs can run at once, each with its own
   arguments.
2. **`/data/ps5-node/args`**, when there is no such file: one file for
   the whole console, so one Node job at a time. This is what works with
   an older daemon, or when the Node ELF is sent as a payload by hand.

Lines that start with `--ps5-` are for the launcher:

| Line | Effect |
| --- | --- |
| `--ps5-env=NAME=value` | set an environment variable |
| `--ps5-cwd=DIR` | change to `DIR` before starting |
| `--ps5-signals` | let Node install its usual signal handlers |
| `--ps5-rlimit` | let Node raise its open-file limit |

Without the last two, Node starts with `kNoDefaultSignalHandling` and
`kNoAdjustResourceLimits`. Both opt-in lines were run once and Node
starts the same way with them; the open-file limit is already at its
maximum on the console (13,952), so nothing is raised.

`run.sh` runs the stored binary once with the arguments it is given:

```bash
ps5ctl.py upload out/Release/node /data/ps5-node/node      # once per build
ps5ctl.py upload tests/node/tour.js /data/ps5-node/js/tour.js
tests/node/run.sh /data/ps5-node/js/tour.js
tests/node/run.sh -p 'process.argv.slice(1)' one "two words"
```

## Results

Firmware 14.10, 2026-12-24, each script run once.

**The full build** (OpenSSL 3.5.4, ICU 77.1 with full data, no
inspector; a 126 MB ELF, what `configure-node.sh` builds):

- `tour.js`: 18 of 18 checks pass.
- `crypto-tour.js`: 12 of 12 checks pass. Hashes and HMAC (52 hashes,
  134 ciphers listed), random bytes and UUIDs, AES-256-GCM, Ed25519 and
  RSA-2048 signatures, PBKDF2 and scrypt, WebCrypto, `Intl` in pt-BR
  (dates, currency, collation, plurals, segmenter), TLS 1.3 and HTTPS
  on loopback, and one HTTPS `fetch` to the internet (status 200 in
  121 ms, checked against the 146 bundled root certificates).
- The console's clock was within a few minutes of the PC's, which
  certificate checks need.
- It runs without `--no-freeze-flags-after-init`: the page-size fix in
  the patch works.
- The script starts 0.15 to 0.18 s after the process, with 113 MiB
  resident.
- Sent as a payload from the PC, a run takes about 21 s end to end,
  nearly all of it sending the 126 MB ELF; the scripts themselves take
  1.4 s and 0.7 s. **Run from the copy stored on the console
  (`ps5ctl.py run`), a one-line script prints after 0.9 to 1.2 s.**
  With Node as first built it was 3.0 to 6.6 s. The console has two
  speeds (it is faster while a registered application is open, see
  `../workspace/README.md`), and each range is one build measured in
  both:

  | Console state on 2026-12-24 | Node as first built | Linked without `-rdynamic` |
  |---|---|---|
  | Fast (about an hour in the evening) | 2.8 to 3.0 s, 2.1 s of it CPU time before the script | 0.82 to 0.94 s, 0.09 s |
  | Slow (afternoon, and from about midnight) | 6.5 to 6.6 s, 5.3 s | 1.11 to 1.22 s, 0.12 s |

  The difference went to the SDK's start-up code: it finds each of the
  352 functions Node takes from the console's libraries by walking
  Node's own table of exported names, and Node's build asks for
  `-rdynamic`, which put 107,168 names there. `ps5-cc` now drops the
  option. `time-run.py` shows when the first output and the end of a
  run arrive; `process.cpuUsage()` on the first line of a script shows
  what the process spent before it.
- Four Node jobs started at the same moment each saw their own
  arguments.
- `os` answers: 16 CPUs, 8.0 GiB, type `FreeBSD`, release
  `0.0-prototype`, an empty host name, load average zero;
  `os.userInfo()` and `os.homedir()` throw (no user database).

Timings against the same scripts under Node 24.11.1 on a desktop PC
(Linux x64), one run each, so read them
as an order of magnitude:

| Check | Console | PC |
| --- | --- | --- |
| `fib(35)` | 138 ms | 103 ms |
| sort of 1,000,000 numbers | 106 ms | 80 ms |
| JSON round trip, 5.7 MiB | 229 ms | 92 ms |
| SHA-256 of 64 MiB | 51 ms (1,252 MiB/s) | 313 MiB/s |
| PBKDF2-SHA-256, 100,000 rounds | 25 ms | 178 ms |

The console is ahead on the two SHA-256 rows. Likely cause, not
checked on the console: its CPU has SHA instructions, and the PC's has
none (`sha_ni` is absent from its `/proc/cpuinfo`).

**The first build** (no OpenSSL, no ICU; a 79 MB ELF, run with
`--no-freeze-flags-after-init` in the argument file): 16 of 18 checks
of `tour.js`; the two that failed need the crypto module. It started
in 0.13 s with 70 MiB resident, and a run took about 15 s end to end.

Not measured: the inspector, long runs, memory growth, workers under
load, HTTPS under load.

## Worker threads: how many, and why the patch changes a default

`workers-alive.js` starts idle workers one at a time. Stock V8 for x64
reserves 512 MiB of address space for the code of each isolate, and so
does each worker. On the console:

| Code range per worker | Result |
| --- | --- |
| 512 MiB (V8's default) | 11 workers alive; starting the 12th fails |
| 128 MiB | 16 of 16 started |
| 64 MiB | 24 of 24 started |

With the default, the 12th worker ends the run: started one at a time,
its `error` event says `EAGAIN`; started together, V8 aborts with
"Fatal process out of memory: Failed to reserve virtual memory for
CodeRange" and the job ends with code 137. The process had about
200 MiB resident at that point, and the console had 8 GiB free. So what
runs out is what a process may reserve, not memory in use. Measured
since (probe 26 in ps5-worker): a process has about 6.8 GiB for
everything it maps, reserved or used.

The patch makes 128 MiB the default for workers on the console
(`node_worker.cc`); `resourceLimits.codeRangeSizeMb` still overrides
it, and the main thread keeps 512 MiB. A worker there reports
`{"maxYoungGenerationSizeMb":192,"maxOldGenerationSizeMb":2048,"codeRangeSizeMb":128,"stackSizeMb":4}`.

Seen once and not again in three more runs: the job started a few
seconds after a job that had died with 11 workers alive aborted with
"Check failed: 12 == errno" in V8 (a failed memory call that did not
answer `ENOMEM`).

## Threads and memory: four scripts

Each of these looks for a limit, so each was run once at a time on the
console, with the console checked before and after. Run them with
`--ps5-env=PS5_VM_TRACE=1` to get the kit's figures at the end (how
much was mapped, how many mappings the console refused).

| Script | What it does | Console, 2026-12-24 |
| --- | --- | --- |
| `wasm-memory.js` | Creates and keeps twelve WebAssembly memories that each declare a 4 GiB maximum, grows one to 100 MiB, then adds three shared memories of 1 GiB and eight worker threads | passes; 5860 MiB mapped at the peak, nothing refused |
| `thread-scaling.js` | The same work (arithmetic, small objects, buffers, compiling, reading a file) in 1, 2 and 4 worker threads at once | 0.9 s, 1.1 to 1.3 s and 1.9 to 2.6 s in three runs; with the console's allocator it was 10.4 s, 35.2 s and 85.9 s |
| `memory-fill.js [MiB]` | Writes and keeps buffers of 64 MiB, then reads them back | 1, 2 and 3 GiB kept intact; 0.9 s, 12.3 s and 26.5 s |
| `heap-fill.js [MiB]` | Fills the JavaScript heap with small objects (`--max-old-space-size=4096`) | 1 GiB kept intact in 1.7 s; with V8's address wishes passed on it died near 700 MiB |

What they showed, in the order it was found (the measures are in
ps5-worker's `probes/RESULTS.md`):

- A WebAssembly memory reserved its whole maximum, and a process has
  about 6.8 GiB to map in all. The patch makes a memory that is not
  shared reserve its initial size plus 16 MiB (`wasm-objects.cc`).
- Worker threads starting together got `EPERM` when V8 made their code
  executable: the SDK's path for that is not safe with threads. The kit
  locks it and repeats a refused request.
- The buffers column of `thread-scaling.js` took 8 s with one thread
  and 58 s with four: the console's `malloc`. The kit links mimalloc.
- V8's heap pages, each mapped at a random address, ran the process out
  of what it may map at 2 to 3 GiB. The kit drops address wishes.
- Still open: writing past the first gigabyte of buffers is slow (about
  11 s for the second, 15 s for the third), and in `thread-scaling.js`
  four threads get through 1.4 to 1.9 times what one does, not four.

## Files: reading is quick, creating is slow

A real `node_modules` (4,288 files in 603 directories, 55 MiB, from a
small TypeScript project) was packed on the PC with `tar -czf` (16 MB),
sent as one file (2.1 s) and unpacked on the console with
`tools/unpack.js`. `tools/tree-hash.js` gave the same SHA-256 over all
paths and contents on both sides. The two symbolic links in `.bin` were
skipped, as `/data` takes none.

| | Console | PC |
| --- | --- | --- |
| Unpack 4,288 files | 33.2 s (129 files/s) | 0.28 s |
| Read all of them back and hash | 0.73 s, then 0.46 s | 0.27 s |
| Remove that tree and a few small ones | about 25 s | |

`fs-bench.js`, per call, on `/data`:

| Step | Console | PC |
| --- | --- | --- |
| `mkdir` | 12.3 ms | 0.03 ms |
| `open` creating a file | 4.1 ms | 0.01 ms |
| first `write` (1.5 KiB) | 2.9 ms | under 0.01 ms |
| `close` | 0.07 ms | under 0.01 ms |
| `stat` | 0.03 ms | under 0.01 ms |
| `readFile` (1.5 KiB) | 0.07 ms | 0.01 ms |
| `unlink` | 5.0 ms | 0.01 ms |
| one 32 MiB file | 146 MiB/s | 3,353 MiB/s |

`fs-parallel.js`, files made per second with each thread in its own
directory: 128 with 1 thread, 252 with 4, 287 with 8, 229 with 16.
Removing those 8,700 files took 42.9 s.

So anything that changes the file table of `/data` costs milliseconds
and several threads only double the rate, while reading costs what it
does on a PC. A tree of 76,000 files would take from five to ten
minutes to unpack, once; loading modules from it afterwards is not the
slow part.

## TypeScript

The `typescript` 5.9.3 package from npm (its `.tgz` as downloaded, 132
files, unpacked with `tools/unpack.js` in 1.3 s) runs on the console:

- `tsc --version` prints `Version 5.9.3`;
- `tsc --strict --target es2022 --module commonjs --outDir ... demo.ts`
  compiles a small file, and the output runs and prints the expected
  line;
- a file with a type error gets `error TS2322` and exit code 2;
- type-checking the small file took 2.9 s inside Node on the console
  (about 1 s for the whole command on the PC), plus the start (6.3 s
  when this was measured, about 1 s since the start-up fix).

TypeScript 7 does not: its npm package starts a native program per
platform (`@typescript/typescript-freebsd-x64` is asked for and does not
exist), and the console starts no other program anyway.

vitest has run a small package's tests in one, two and four test
threads (`../vitest/README.md`), and two libraries of a real workspace,
21 test files and 341 tests (`../workspace/README.md`). No whole
application has run yet.

## Starting a process

`spawn-once.js` calls `child_process.spawn` once, on an ELF built for
the console. With Node as first built, run once:

```
[9 ms] calling spawn
[25 ms] spawn returned, child pid undefined
[27 ms] event error: ENOENT spawn /data/ps5-worker/job_exit7.elf errno -2
[32 ms] event close: code -2, signal null
[2139 ms] after: file ok, worker 42, rss 77 MiB
```

`fork` works from Node; the kernel refuses to run the program (`execve`
of a payload ELF answers "Exec format error", and `execvp` then likely
tries a shell that does not exist, hence `ENOENT`; that last part is
not checked). Node keeps working afterwards. So stock `child_process`
starts nothing on the console, and parallel work inside Node means
worker threads.

That build made a child each time, only for the child to fail, and the
error came late: vitest with its default pool (processes) printed its
banner and then nothing for 170 s. Since 2026-12-25 the libuv patch
makes `uv_spawn` answer `ENOSYS` before `fork` (in the binary the
function is a few stores and a return, no call), so no child is
created:

```
[8 ms] calling spawn
[10 ms] spawn threw: ENOSYS spawn ENOSYS
[2122 ms] after: file ok, worker 42, rss 109 MiB
```

and the same vitest run ends in 12.8 s with `Failed to start forks
worker ... Caused by: Error: spawn ENOSYS`.

Not run, on purpose: sending signals.
