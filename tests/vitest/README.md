# vitest on the console: a small TypeScript package

A package of two TypeScript source files and nine test files (51 tests:
plain assertions, an async test, fake timers, an inline snapshot, and a
check that the test runs in a worker thread), with vitest 4.1.0, vite
8.4.6 and rolldown 1.6.0 as installed by `npm install` on 2026-12-24.

## Result

2026-12-24, Node 24.11.1 of this port, stored on the console. All 51
tests pass in every setting tried; the time is the one vitest reports.

| Test threads | One thread reused for every file (`--no-isolate`) | A fresh thread per file |
|--------------|---------------------------------------------------|-------------------------|
| 1 | 1.28 s | 3.99 s |
| 2 | 1.38 s | 2.81 s |
| 4 | 1.67 s | 2.71 s, and 2.64 s in a second run |

On the PC, one reused thread: 0.9 s. When the table was measured, the
whole command took about 6.3 s more on the console, which passed before
Node started.

Later the same day, with Node linked without `-rdynamic` (see
`../node/README.md`): one reused thread 0.79 s, four reused threads
1.05 s, and the whole command 2.95 s and 3.15 s. For about an hour that
evening the console ran everything faster than when the table was
measured, the old binary too (0.76 s with one reused thread, 4.99 s for
the whole command). Around midnight it was back at the table's speed:
one reused thread 1.32 to 1.47 s, with either binary. What switches the
console between the two was found the next day: it is faster while a
registered application is open (see `../workspace/README.md`).

The two runs with four fresh threads had 11 and 13 worker threads
alive at once (five or six of the bundler's, the rest for tests), 4408
and 4271 MiB mapped at the peak, and no mapping refused.

Reused threads are the quick way on the console: a fresh thread per
file pays for starting a thread and loading vitest in it nine times,
and four threads take a third less time than one, not three quarters.

### How it got there

The first build ran one reused thread in 2.45 s and could not start two:
`Fatal process out of memory: Failed to reserve virtual memory for
CodeRange`, Node ending itself with exit code 137. Four things were in
the way, none of them in vitest (measures in ps5-worker's
`probes/RESULTS.md`):

1. A process on the console has about 6.8 GiB for everything it maps,
   reserved or used, and in this build a WebAssembly memory reserved its
   whole maximum. The patch makes a memory that is not shared reserve
   what it starts with.
2. The SDK's way of making memory executable is not safe with threads.
   The kit puts a lock around it and repeats a request refused by
   mistake.
3. The console's `malloc` collapses when a second thread uses it. The
   kit links mimalloc instead.
4. V8 asked for every small heap page at a random address, and the
   console charges a mapping that stands alone far more than its size.
   The kit drops those address wishes.

With the four, the run with one reused thread went from 2.45 s to
1.28 s.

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

And the pool: `threads`, set in `vitest.config.ts` (the default pool
starts processes, which the console refuses). With `projects` in the
config that setting is not inherited; pass `--pool=threads` on the
command line, as `../workspace/README.md` does.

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
    $W/node_modules/vitest/vitest.mjs run --maxWorkers=4 --no-isolate
```

Add `--ps5-env=PS5_VM_TRACE=1` to see, at the end, how much the run
mapped and whether anything was refused.

`count-workers.cjs` is a preload that prints, at exit, how many worker
threads the main thread started and how many were alive at once, by
script. The three thread settings keep the bundler's own pool small
(eight threads on a PC by default, three to five with them).

## Not measured

- More than four test threads. An ELF job runs on five CPUs.
- A test count anywhere near a whole application's. Two libraries of a
  real workspace, one with a dependency, are in `../workspace/README.md`.
- Whether the lower memory ceiling (`PS5_WASM_MAX_PAGES`) is still
  needed: every passing run had it. The bundler's memory is shared, so
  without it 4 GiB of the 6.8 GiB would be reserved at once.
- Coverage, the browser mode, the UI, watch mode.
