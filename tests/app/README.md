# vitest on the console: a whole application's unit tests

One application of a private pnpm + Nx monorepo, copied as it is with
the three libraries it imports through path aliases: an HTTP API in
TypeScript. 1,004 test files, 9,456 tests. 95 of the files are
integration tests that skip themselves when their database is not
configured, which leaves 909 files to run. The sources are not in this
repository; what is here is what it took to run them, the settings, and
the results.

Tools at the versions the monorepo pins: vitest 4.1.0, vite 8.0.1,
rolldown 1.0.0-rc.10, TypeScript 5.9.3.

## Result

2026-12-25, Node 24.11.1 of this port, stored on the console.

**894 of the 909 files pass on the console, against 897 on the PC, and
the whole suite takes about 3 min 48 s there against 1 min 52 s on the
PC: twice as long.** That is with another homebrew application open
behind the console's home screen, which is the faster of the console's
states (see `../workspace/README.md`).

| Run | vitest reports | The whole command | Files passed / failed | Tests passed / failed |
|---|---|---|---|---|
| PC, as the monorepo runs it: native bundler, 6 child processes | 111.96 s | 112.5 s | 897 / 12 | 9,079 / 16 |
| Console, 4 threads, started with nothing open, an application opened part way | 288.47 s | 293 s | 891 / 18 | 9,057 / 38 |
| Console, 4 threads, application open behind the home screen | 231.56 s | 233 s | 891 / 18 | 9,057 / 38 |
| Console, 5 threads, same state | 224.32 s | 226 s | 891 / 18 | 9,057 / 38 |
| Console, 5 threads, same state, with the temporary-directory preload | 227.83 s | 229 s | 894 / 15 | 9,075 / 20 |

Every console run used a fresh thread per file (`--pool=threads`,
isolation on) and the bundler's WebAssembly build on one thread. The
console answered after each run; its CPU was at 50 to 53 °C and the
memory probe read the same before and after (158 to 161 ns per random
read).

The 12 files that fail on the PC fail in this copy only: they check the
rest of the monorepo (lint rules, deployment and infrastructure files),
which was not copied. They fail on the console the same way.

### What fails only on the console

Three files, one test or two in each:

| What the test does | Why it fails | Kind |
|---|---|---|
| Starts `node` as a child process (`spawnSync`) | `ENOSYS`: the console runs no other program | A limit of the console |
| Rewrites a small file 600 times (write beside, then rename) under vitest's 5 s limit | It takes 6.2 s on `/data`, where creating a file costs about 7 ms; 0.45 s on the PC. With `--testTimeout=60000` it passes | A slow disk operation, not a wrong result |
| Two tests of an HTTP handler that reach a rate limiter backed by a database on `localhost` | Connection refused. They pass on the PC only because a development database is listening there: with the port pointed at a closed one, the same two fail on the PC | The tests need a database; nothing about the port |

Before the preload, three more files failed: each asks `os.tmpdir()`
for a place to create a directory, and the answer was `/tmp`, which
the console does not have (below).

### Where the time goes

As vitest reports it. `transform` and `import` are summed over the
workers, so they exceed the wall time.

| | PC, native, 6 processes | Console, 4 threads | Console, 5 threads |
|---|---|---|---|
| Wall time | 112 s | 232 s | 224 to 228 s |
| transform (TypeScript to JavaScript, the bundler) | 34 s | 86 s | 109 to 117 s |
| import | 440 s | 605 s | 751 to 754 s |
| the tests themselves | 33 s | 49 s | 60 to 74 s |

- **A fifth thread gains almost nothing** (232 s to 224 to 228 s): the
  sums grow as the wall time shrinks.
- **Most of the time is loading modules, on both machines.** Each test
  file gets a fresh thread and imports its part of the application
  again.
- **Reusing one thread is not an option for this suite.** With
  `--no-isolate` the run takes 29 s on the PC, but 78 files and 469
  tests fail: the tests count on a fresh module state per file.

### With nothing open on the console

No whole run was made in the slow state. Two small folders of the
application (one thread): 29.6 s inside vitest and 34.8 s for the
command on the console, 21 s of it in the bundler; 3.67 s on the PC
with the same WebAssembly bundler and 2.83 s with the native one. So
about eight times the PC's time in that state, for that sample.

## What had to change

Nothing in the application's sources or tests. Around them, on top of
what `../workspace/README.md` lists (flat `node_modules` from npm, the
bundler's WebAssembly build with helper packages of its own date,
`PS5_WASM_MAX_PAGES=20480`, `--pool=threads` on the command line):

1. **A `package.json` of its own**, listing what the application and
   its three libraries import at the versions the monorepo has
   installed. `npm install` gives 249 packages, 162 MB, 13,194 files,
   none with a native part once rolldown's Linux file is removed.
2. **The path aliases written out.** Nx's plugin reads them from
   `tsconfig.base.json`; `vitest.config.mts` here has the same thing as
   `resolve.alias` entries (with placeholder names).
3. **A temporary directory that exists.** See the next section.
   `../../cli/console/tmpdir-preload.cjs`, passed to the test threads
   through `test.execArgv`.

Getting it there: the archive is 26 MB with 19,516 entries; unpacking
its 16,944 files on `/data` took 155 s, 109 files a second.

All three steps, and sending only what changed between runs, are now
one command: `ps5-vitest`, in [`../../cli`](../../cli/README.md). The
run below is the one by hand that the numbers above come from.

The command, from `../node`:

```sh
W=/data/ps5-node/work/app
./run.sh -t 540 --ps5-cwd=$W \
    --ps5-env=PS5_PRELOAD=$W/tmpdir-preload.cjs \
    --ps5-env=PS5_WASM_MAX_PAGES=20480 \
    --ps5-env=NAPI_RS_ASYNC_WORK_POOL_SIZE=1 \
    --ps5-env=TOKIO_WORKER_THREADS=1 --ps5-env=RAYON_NUM_THREADS=1 \
    --ps5-env=NO_COLOR=1 \
    $W/node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=5
```

## Found on the way: Node does not trust the environment on the console

`os.tmpdir()` answered `/tmp` with `TMPDIR` set to a directory on
`/data`. A payload runs with a real user id of 1 and an effective one
of 0 (group ids 1 and 1). Node's `SafeGetenv` (`src/node_credentials.cc`)
refuses to read the environment when the two user ids differ, as for a
set-uid program, so `TMPDIR` is ignored, and so is everything else Node
reads that way (`NODE_OPTIONS` and the home directory among them).

The fix belongs in the port's Node patch: skip that check on the
console, where every payload looks like this. It is not made yet; it
needs a Node rebuild. Until then the preload here overrides
`os.tmpdir()`.

Two things about the preload cost a run each:

- `--ps5-env=TMPDIR=...` changes nothing, for the reason above.
- `--require` on Node's command line does not reach vitest's test
  threads: vitest gives each thread its own option list. `test.execArgv`
  in the config does.

## Not measured

- A whole run with nothing open on the console.
- The application's database integration tests (they need a database
  the console can reach) and the monorepo's front ends (jsdom).
- Type checking of the application.
- Fan noise and power in the fast state.
- Sending only changed files, and bringing results back in a form a
  tool can read.
