# vitest on the console: two libraries of a real workspace

Two libraries of a private pnpm + Nx monorepo, copied as they are: 530
files, 2.8 MB, 21 test files, 341 tests (12 files and 240 tests in one
library, 9 and 101 in the other, which imports zod). The sources are
not in this repository; what is here is what it took to run them and
the two preloads that found out why the first runs printed nothing.

Tools at the versions the monorepo pins: vitest 4.1.0, vite 8.0.1,
rolldown 1.0.0-rc.10, TypeScript 5.9.3, zod 4.4.1, tslib 2.8.1.

## Result

2026-12-25, Node 24.11.1 of this port, stored on the console. **All 341
tests pass in every setting tried.** Each cell is the time vitest
reports, then the whole command.

| Test threads | Console | PC, same setup (WebAssembly bundler, threads) |
|---|---|---|
| 1, reused for every file (`--no-isolate`) | 4.61 to 4.68 s, 7.5 s | 1.41 s, 1.96 s |
| 2, reused | 4.13 to 4.27 s, 7.0 to 7.15 s | not run |
| 4, reused | 4.99 to 5.15 s, 7.8 to 8.1 s | 0.93 s, 1.48 s |
| 1, a fresh thread per file (the monorepo's default) | 13.47 s, 16.4 s | 3.94 s, 4.48 s |
| 4, a fresh thread per file | 8.46 to 8.49 s, 11.3 to 11.4 s | 1.35 s, 1.90 s |

The same two libraries on the PC the way the monorepo runs them (native
bundler, child processes, without Nx): 1.02 s with one reused worker,
0.96 s with six isolated ones; 1.3 to 1.5 s for the whole command.

So for this code the console takes four to five times as long as the
PC, and the best setting is one or two reused threads.

The console was in the slower of its two states for all of this: no
application was open on it.

### With an application open on the console

The same run (one reused thread), repeated the same night while the
console's owner opened another homebrew application, sent it behind
the home screen and closed it. All 341 tests passed each time.

| State of the console | vitest reports | transform | import | tests | The whole command |
|---|---|---|---|---|---|
| Nothing open | 4.61 to 4.68 s | 2.31 to 2.34 s | 2.9 s | 0.82 s | 7.5 s |
| Application in front, at its menu | 3.14 s | 1.46 s | 1.82 s | 0.67 s | 5.44 s |
| Application open behind the home screen | 1.87 s | 0.83 s | 1.05 s | 0.42 s | 3.45 s |
| Application closed one to two minutes before | 2.66 s | 1.23 s | 1.56 s | 0.55 s | 4.64 s |
| PC, as the monorepo runs it | 1.02 s | | | | 1.3 to 1.5 s |

So the console takes under twice the PC's time while an application
sits open behind the home screen, and the speed does not drop at once
when it is closed. What changes is mostly memory speed; the measures
are under probe 30 in ps5-worker's `probes/RESULTS.md`. Not measured:
other thread counts in the fast state, and whether any application has
this effect.

### Where the time goes

One reused thread, as vitest reports it:

| | Console | PC, WebAssembly bundler | PC, native bundler |
|---|---|---|---|
| transform (TypeScript to JavaScript, the bundler) | 2.31 to 2.34 s | 0.56 s | 0.23 s |
| import | 2.9 s | | |
| the tests themselves | 0.82 s | 0.40 s | |

- **The bundler is half the run.** It is rolldown's WebAssembly build,
  on one thread. The bundler alone on the console: loaded after
  345 ms, first synchronous transform done at 374 ms, first
  asynchronous one at 618 ms (PC: 131, 143 and 224 ms).
- **More test threads do not help**, because they all wait for that one
  bundler thread: with two the transform times add up to 3.5 to 3.7 s,
  with four to 7.4 s.
- **More bundler threads crash this rolldown version, on a PC too.**
  With `TOKIO_WORKER_THREADS=2` or `4` the WebAssembly build of
  1.0.0-rc.10 panics at `parking_lot_core-0.9.12/src/thread_parker/wasm.rs:26`
  ("unreachable"): 9 runs of 9 on the PC, and on the console (2: the
  same panic; 4: "memory access out of bounds"). With the three thread
  settings left unset it works, but slower: 6.08 s with four reused
  threads, 16 worker threads started and 13 alive at once.
- **A fresh thread per file costs 9 s** with one thread: starting a
  thread and loading vitest in it 21 times.
- About 2.9 s of the whole command pass outside the time vitest
  reports. Node's start is 1.15 s of it; the rest is not split.
- Each library alone: 2.38 s (240 tests) and 3.48 s (101 tests, zod).

Getting it there: the archive is 12.0 MB and uploads in 1.2 s;
unpacking its 2,166 files and 306 directories (57.5 MB) took 17.6 s,
123 files a second.

## What had to change

Nothing in the libraries' sources or tests. Around them:

1. **Flat `node_modules` from npm**, not pnpm's layout, which is made
   of symbolic links and `/data` has none. A `package.json` with the
   five packages above at the monorepo's versions, and `npm install`.
2. **The bundler's WebAssembly build**,
   `@rolldown/binding-wasm32-wasi@1.0.0-rc.10`, with the Linux `.node`
   files removed, as in `../vitest/prepare.sh`. **Its helper packages
   must be the ones released before it.** With `@emnapi/core` 1.9.1
   (what the monorepo's lockfile lists) or 1.11.3 (what npm picks),
   every asynchronous call of the bundler fails, on a PC too, with
   `Cannot read properties of undefined (reading 'whenLoaded')`: the
   JavaScript side and the compiled side disagree about a structure.
   These work:

   ```sh
   npm install --no-save --force @rolldown/binding-wasm32-wasi@1.0.0-rc.10 \
       @emnapi/core@1.8.1 @emnapi/runtime@1.8.1 @emnapi/wasi-threads@1.1.0 \
       @napi-rs/wasm-runtime@1.1.1 @tybys/wasm-util@0.10.1
   ```

3. **A memory ceiling above what this bundler starts with.** The
   loader line patched by `../vitest/prepare.sh` reads
   `PS5_WASM_MAX_PAGES`. rc.10 starts with 16384 pages, and with the
   ceiling at 16384 it ends with "OS can't spawn worker thread:
   Resource temporarily unavailable". 16640 and up work; these runs
   used 20480 (1.25 GiB).
4. **The two Nx plugins out of the vitest config** (path aliases and
   asset copying; Nx has a native part). `vitest.config.mts` here is
   the root config that took their place: one entry per library, with
   the library's own settings.
5. **`--pool=threads` on the command line.** `pool: 'threads'` at the
   root of a config with `projects` is not inherited by them, and the
   default pool starts processes.

## The run that printed nothing

The first runs on the console printed vitest's banner and nothing more
until the 170 s timeout. Two preloads, kept here, found the cause:

- `stall-report.cjs` (`--require`): after `STALL_S` seconds (30 by
  default) it prints, for the main thread and each worker, what keeps
  the event loop alive and where each pending promise was created, and
  ends the run with code 6. It showed the main thread alive, only
  sockets and timers active, and vitest waiting in `PoolRunner.start`.
- `start-log.cjs` (`--require`): logs every `new Worker` (script,
  online, first message, error, exit) and every `child_process` call.
  It showed no test worker ever being created, and on the PC the same
  config calling `child_process.fork(workers/forks.js)`.

So the projects were on the default pool. Node forked for each request,
the kernel refused `execve` in the child, and vitest went on waiting.
Since then the libuv patch makes `uv_spawn` fail with `ENOSYS` before
`fork` (`../node/README.md`, "Starting a process"), and the same
mistake ends in 12.8 s with `Caused by: Error: spawn ENOSYS`.

## Running it

In a directory with `libs/`, `tsconfig.base.json`, `vitest.config.mts`
and the `node_modules` described above, packed and unpacked as in
`../vitest/README.md`:

```sh
W=/data/ps5-node/work/my-libs
../node/run.sh -t 180 --ps5-cwd=$W \
    --ps5-env=PS5_WASM_MAX_PAGES=20480 \
    --ps5-env=NAPI_RS_ASYNC_WORK_POOL_SIZE=1 \
    --ps5-env=TOKIO_WORKER_THREADS=1 --ps5-env=RAYON_NUM_THREADS=1 \
    --ps5-env=NO_COLOR=1 \
    $W/node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --no-isolate
```

When a run stops printing, add `--require $W/stall-report.cjs` (and
`--ps5-env=STALL_S=20`) or `--require $W/start-log.cjs` after uploading
them.

## Not measured

- Libraries that import each other through the workspace's path
  aliases: these two do not, which is why the alias plugin could go.
- An application: more test files by two orders of magnitude, a
  database, or a browser-like environment (jsdom).
- A newer rolldown WebAssembly build, where more bundler threads may
  work.
- Coverage, watch mode, more than four test threads.
- Why the whole command takes 2.9 s more than vitest reports.
