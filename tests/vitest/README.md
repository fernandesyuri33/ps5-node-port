# vitest on the console: a small TypeScript package

A package of two TypeScript source files and nine test files (51 tests:
plain assertions, an async test, fake timers, an inline snapshot, and a
check that the test runs in a worker thread), with vitest 4.1.0, vite
8.4.6 and rolldown 1.6.0 as installed by `npm install` on 2026-12-24.

## Result

2026-12-24, Node 24.11.1 of this port, stored on the console.

| Run | Console | PC, same settings |
|-----|---------|-------------------|
| One test thread, reused for every file (`--maxWorkers=1 --no-isolate`) | 9 files, 51 tests pass; vitest reports 2.45 s (transform 1.66 s, import 1.82 s, tests 172 ms); 11.7 s for the whole command, of which about 6.3 s pass before Node starts | 51 pass; vitest reports 0.9 s |
| Two test threads, a fresh one per file (`--maxWorkers=2`) | fails twice: `Fatal process out of memory: Failed to reserve virtual memory for CodeRange` while two worker threads start; Node ends itself with exit code 137, no test file finishes | 51 pass |

So vitest runs a TypeScript package on the console, one test thread at a
time. More than one test thread does not start yet, and why is not
known:

- the passing run had four worker threads alive (three of the bundler's,
  one for tests); the same two thread run on the PC has at most eight
  alive at once;
- without the bundler, sixteen worker threads start in the same Node
  (see `../node/README.md`), and each reserves 128 MiB;
- the bundler's WebAssembly build asks for one shared memory of 1 GiB
  with room to grow to 4 GiB. With the ceiling lowered to 1 GiB the two
  thread run fails the same way. In this build a WebAssembly memory
  reserves its ceiling and no guard pages (the trap handler is off; on
  the PC the same memory reserves 8 GiB).

Those sizes add up to far less than the eleven 512 MiB reservations that
were measured to fit, so the limit is not simply a total of reserved
address space. Measuring what the console counts needs a probe of its
own; it has not been run.

Also measured on the console: loading the bundler's WebAssembly build
alone takes 0.3 s, and transforming a small TypeScript file with it
58 ms (`bundler-only.cjs`; PC: 0.19 s and 24 ms).

Unpacking the archive (821 files, 52 MB, 12 MB packed) took 6.7 s on the
console, and the tree hash matched the PC's.

## What had to change

Nothing in vitest, vite or the tests. Under `node_modules`, done by
`prepare.sh`:

- rolldown's native part is a Linux `.node` file; the console cannot
  load it. Its WebAssembly build, `@rolldown/binding-wasm32-wasi`, is
  installed next to it and the Linux files are removed. rolldown finds
  the WebAssembly build by itself when no native one loads.
- lightningcss has a native part too; these tests never load it.
- one line of the WebAssembly loader, so `PS5_WASM_MAX_PAGES` can lower
  the memory ceiling.
- `node_modules/.bin` is left out: symbolic links.

And on the command line: `--pool=threads` (set in `vitest.config.ts`;
the default pool starts processes, which the console refuses).

## Running it

On the PC, with `PS5_WORKER` and `PS5_HOST` set as for `../node/run.sh`:

```sh
./prepare.sh /tmp/vitest-demo.tar.gz
python3 $PS5_WORKER/daemon/ps5ctl.py upload /tmp/vitest-demo.tar.gz /data/ps5-node/work/vitest-demo.tar.gz
python3 $PS5_WORKER/daemon/ps5ctl.py upload ../../tools/unpack.js /data/ps5-node/js/unpack.js
../node/run.sh -t 120 /data/ps5-node/js/unpack.js \
    /data/ps5-node/work/vitest-demo.tar.gz /data/ps5-node/work/vitest-demo

W=/data/ps5-node/work/vitest-demo
../node/run.sh -t 180 --ps5-cwd=$W \
    --ps5-env=PS5_WASM_MAX_PAGES=16384 \
    --ps5-env=NAPI_RS_ASYNC_WORK_POOL_SIZE=1 \
    --ps5-env=TOKIO_WORKER_THREADS=1 --ps5-env=RAYON_NUM_THREADS=1 \
    --ps5-env=NO_COLOR=1 \
    --require $W/count-workers.cjs \
    $W/node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-isolate
```

`count-workers.cjs` is a preload that prints, at exit, how many worker
threads the main thread started and how many were alive at once, by
script. The three thread settings keep the bundler's own pool small
(eight threads on a PC by default, three to five with them).

## Not measured

- More than one test thread (see above).
- A package with dependencies of its own, a workspace, or a test count
  anywhere near a real project's.
- Whether the lower memory ceiling is needed for the one thread run: the
  passing run had it, and no run was made without it.
- Coverage, the browser mode, the UI, watch mode.
