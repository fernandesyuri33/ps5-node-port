# ps5-node-port

An attempt to run Node.js on a PlayStation 5 as a payload, built with the
[PS5 payload SDK](https://github.com/ps5-payload-dev/sdk). It starts from a
console that is already unlocked; nothing here unlocks one.

**Status: Node.js 24.11.1 runs on the console, with crypto, HTTPS and
`Intl` (2026-12-24).** The build with OpenSSL and ICU passed 18 of 18
checks of a first tour (files, streams, zlib, TCP and HTTP on loopback,
`fetch`, DNS, a worker thread, WebAssembly, ES modules) and 12 of 12 of
a second one (hashes, ciphers, signatures, WebCrypto, `Intl`, TLS, and
an HTTPS request to the internet). It runs from a copy stored on the
console, each job with its own arguments, and the TypeScript 5.9
compiler runs on it. vitest runs on it the unit tests of a whole
application of a real workspace (909 test files, 9,400 tests; 894 files
pass, 897 on a PC) in about twice the PC's time when the console is in
its faster state (2026-12-25). One command, `ps5-vitest` (`cli/`), sends
a project's changed files, runs its tests there and brings the results
back, and `ps5-tsc` does the same for type checking. It is not a usable Node yet: it cannot
start other programs, and it does not read `TMPDIR` or `NODE_OPTIONS`
(see the open questions).

It is the companion of [ps5-worker](https://github.com/fernandesyuri33/ps5-worker),
which runs jobs on the console for agents on a PC and holds the probes
and the measurements this port is based on (`probes/RESULTS.md` and
phase 7 of `ROADMAP.md` there).

## What is here

| Path | What it is |
| --- | --- |
| `kit/` | A compiler wrapper for the SDK (`bin/ps5-cc`, `bin/ps5-c++`) and what it links into every program: a replacement for the SDK's system call stubs, a lock around memory mapping, an allocator that works with threads (mimalloc, downloaded by a script), a stand-in `<malloc.h>`; and `configure-node.sh`. See `kit/README.md` |
| `patches/libuv-1.51.0.patch` | Changes to libuv 1.51.0 (tag `v1.51.0`). Among them: `uv_spawn` answers `ENOSYS` without creating a child, because the console runs no other program |
| `patches/node-24.11.1.patch` | Changes to the Node.js 24.11.1 source tree: the same libuv changes, two gyp files, six V8 files (page size, address hints, how much a WebAssembly memory reserves, and, only with `PS5_TITLE` defined, where a homebrew application keeps the built-in routines), a `main` that reads its arguments from a file, and a smaller code range for worker threads |
| `tests/libuv/` | How libuv's own tests were run on the console, the list that was run, and the verdict per test |
| `samples/v8-hello/` | The first V8 program that ran on the console, how to build it, and its output |
| `tests/kit/` | Tests of the kit: one script for a PC, two small programs for the console |
| `tests/node/` | Two tours of Node on the console (the basics; crypto, `Intl` and HTTPS), their results, how a Node payload gets its arguments, and what was measured about worker threads, memory, files and TypeScript |
| `tests/vitest/` | A small TypeScript package with 51 vitest tests, the script that prepares its `node_modules` for the console, and what happened when it ran there |
| `tests/workspace/` | Two libraries of a real workspace under vitest (341 tests): the timings against a PC, what had to change around them, and two preloads that show why a run stops printing |
| `tests/app/` | A whole application of the same workspace under vitest (909 test files): the timings against a PC, what fails only on the console and why, an example config, and the preload it needed (now `cli/console/tmpdir-preload.cjs`) |
| `cli/` | `ps5-vitest`: one command that sends the console the files of a TypeScript project that changed, runs its vitest tests there and brings the results back. For any project with vitest and vite 8 or later. `ps5-tsc` checks types there. See `cli/README.md` |
| `tools/` | `unpack.js` unpacks a `.tar` or `.tar.gz` with Node alone, which is how a whole directory gets to the console; `tree-hash.js` says whether it arrived whole |

## What was measured on the console

Firmware 14.10, SDK v0.50.

- **libuv's own test suite: 298 of 335 tests pass**, 5 do not apply, 32
  fail (`tests/libuv/results.tsv`). The tests that start processes, send
  signals or change priority, affinity or limits were left out on
  purpose and are not in that count.
- The 32 failures are limits of the console, not of the port:
  - `/data`, the only writable place with room, takes no symbolic links,
    hard links, named pipes or Unix sockets bound to a path;
  - `/data` does not keep a file's access time;
  - there is no user database, no host name and no load average;
  - `SO_REUSEPORT` load balancing is refused.
- `fork` works in a payload; `execve` of an SDK-built ELF is refused
  ("Exec format error"). A runtime on the console cannot start another
  program the usual way.
- A 4 GiB address reservation works and pages can go between writable
  and executable; a 16 GiB reservation is refused.
- V8 13.6 runs, with the JIT and WebAssembly, after two changes for
  things the console does differently:
  - its pages are 16 KiB, and V8 assumes 4 KiB for x64 when it aligns
    data it later makes read-only (`build_config.h`). The start-up
    snapshot made on a PC with 4 KiB pages loads as it is;
  - `mmap` with an address hint at 2^40 or above fails with `ENOMEM`
    instead of picking another address; hints up to 2^36 were honoured.
    V8 picks random hints up to 2^46, so the patch keeps them between
    32 and 64 GiB and retries without a hint (`platform-posix.cc`).
    Since then the kit drops address wishes altogether (see below).
- Node 24.11.1 runs: see `tests/node/README.md` for the checks, the
  timings against a PC and what was left out on purpose. From there
  too:
  - a run from the binary stored on the console prints its first line
    after 0.9 to 1.2 s. It was 3.0 to 6.6 s until the kit stopped
    passing `-rdynamic` on: the SDK's start-up code walks the program's
    whole table of exported names once for each imported function. The
    two ends of each range are two states of the console, see the open
    questions;
  - `child_process` fails at once with `ENOSYS` and creates no child:
    the kernel refuses `execve`, so the libuv patch answers before
    `fork`. A tool that starts processes by default now says so instead
    of waiting for a child that never comes;
  - with V8's default of 512 MiB of code range per isolate, the 12th
    worker thread cannot start; the patch gives workers 128 MiB;
  - on `/data`, creating a file costs about 7 ms and a directory 12 ms
    (129 files per second unpacking a real `node_modules`), while
    reading is as quick as on a PC;
  - the TypeScript 5.9.3 compiler runs; TypeScript 7, a native program,
    cannot.
- A process has about 6.8 GiB for everything it maps, reserved or used,
  when the console chooses the addresses. Four things about memory and
  threads follow from measurements, and the kit or the patch deals with
  each (`kit/README.md`, `tests/node/README.md`):
  - a WebAssembly memory reserved its whole maximum, 4 GiB for a module
    that declares none; a memory that is not shared now reserves what
    it starts with;
  - the SDK makes memory executable through kernel helpers that two
    threads must not use at once, and a request can be refused by
    mistake; the kit locks and repeats;
  - the console's `malloc` takes 0.26 µs for a small block with one
    thread and 117 µs with four; the kit links mimalloc (0.06 µs with
    four);
  - a mapping at an address of the program's choice, away from the
    others, costs far more than its size, and V8 maps every 256 KiB
    heap page that way; the kit lets the console place them. A 1 GiB
    JavaScript heap then holds where it died near 700 MiB.
- With those, vitest passes the 51-test demo with four test threads
  (1.28 s with one reused thread, 2.7 s with four fresh ones), sixteen
  worker threads start, and 3 GiB of buffers are written and read back.

## The system call stubs

The SDK's `libc.a` has 233 functions (`libc/syscalls.c` in the SDK) that
are a bare `syscall; ret`. When the kernel refuses a call it sets the
carry flag and leaves the error number in `rax`; those stubs return that
number as if it were the result and leave `errno` alone. `dup(999)`
returns 9, `symlink()` on `/data` returns 45, and a caller checking for
`-1` sees success.

`kit/src/ps5-syscalls.S` defines the same 233 names with the carry flag
checked, `errno` set and `-1` returned. The linker takes the SDK's
object only when one of its names is still undefined, so the replacement
has to come first on the link line; `kit/bin/ps5-cc` does that.
Reported to the SDK project as
[ps5-payload-dev/sdk#97](https://github.com/ps5-payload-dev/sdk/issues/97).

Two calls fail in the kernel whatever they are given, stubs fixed or
not: `utimensat` (`EACCES`) and `futimens` (`ESRCH`). The libuv patch
uses `utimes`, `futimes` and `lutimes` instead.

## Building

Needs the PS5 payload SDK (v0.50 was used), clang, make and Python 3 on
a Linux PC.

```bash
export PS5_PAYLOAD_SDK=/path/to/ps5-payload-sdk
kit/get-mimalloc.sh              # once: downloads mimalloc 2.5.6, checks its hash
make -C kit                      # builds kit/lib
tests/kit/pc/run.sh              # optional: the kit's tests that run on a PC
```

libuv alone:

```bash
git clone --branch v1.51.0 https://github.com/libuv/libuv.git
cd libuv && git apply ../patches/libuv-1.51.0.patch
$PS5_PAYLOAD_SDK/bin/prospero-cmake -S . -B build -DLIBUV_BUILD_SHARED=OFF
cmake --build build --target uv_a
```

Link programs that use it with `kit/bin/ps5-cc`, so the replacement
stubs come first and the lock and the allocator are linked in.

Node.js:

```bash
# in an unpacked node-v24.11.1 source tree
git apply /path/to/ps5-node-port/patches/node-24.11.1.patch
/path/to/ps5-node-port/kit/configure-node.sh
make -C out BUILDTYPE=Release -j8
```

The result is `out/Release/node`, a 126 MB ELF to send to the console
as a payload. This is the build that ran on the console. An earlier one
had `--without-intl --without-ssl` added to `configure-node.sh` and came
to 79 MB.

Things learned on the way, so nobody has to learn them twice:

- Call `configure.py` directly (as `configure-node.sh` does); Node's
  `configure` shell script rejects Python 3.14.
- The ninja generator fails for a cross build ("multiple rules generate
  ... js_protocol.stamp"). The default make generator works.
- Node's gyp files assume the build tools and the result are for the
  same system. `GYP_DEFINES=host_os=linux` and the changes to `v8.gyp`
  and `uv.gyp` make the tools build for Linux and the rest for the
  console.
- The SDK's compiler refuses V8's `preserve_most` calling convention; it
  is switched off for the console in `v8config.h`.
- For a target system V8 does not know, `V8_TARGET_OS_LINUX` is derived
  from the PC and is defined empty, so `#if V8_TARGET_OS_LINUX` in two
  wasm files does not preprocess. The patch changes those to
  `#ifdef`/`defined()`.
- Do not pass `V=0` to make: gyp's Makefile tests `ifdef V`, so any
  value means verbose, and the log grows to gigabytes.
- Keep the source tree under a short path. The rule that archives
  `libv8_base_without_compiler.a` puts about 900 absolute object paths
  in one shell argument, and Linux limits a single argument to 128 KiB
  ("printf: Argument list too long"). If the tree is already built under
  a long path, a short symbolic link to `out` plus
  `make builddir_name=/short/link` gets around it.
- The host tool `mksnapshot` needs `-latomic` with clang and libstdc++;
  the patch adds it in `v8.gyp`.
- Node links `-lm -lutil -lkvm`, which the SDK does not have as separate
  libraries (the math functions are in its libc). The kit makes empty
  ones, plus stand-ins for `dl_iterate_phdr` and `initgroups`.
- After editing a `.gyp` file, run `configure-node.sh` again; otherwise
  make tries to regenerate the Makefile through `./configure.py` with
  the wrong interpreter and stops.
- A change in V8's base library relinks the host tools, they regenerate
  headers, and nearly all of V8 compiles again for both systems. To try
  a change in one file, take its compile command from
  `out/.deps/<path>.o.d` and run it by hand.
- A change in the kit alone (`kit/src/`) needs no compiling in the Node
  tree: `make -C kit`, remove `out/Release/node`, and make links it
  again in under a minute.
- The whole build takes hours on a desktop PC and several GB of disk.

## Open questions

- A project of real size, beyond unit tests. A 51-test demo, two
  libraries of a real workspace (`tests/workspace/README.md`) and one
  whole application of it have run: 909 test files in about 3 min 48 s
  with an application open on the console, against 1 min 52 s on the
  PC; 894 files pass there and 897 on the PC (`tests/app/README.md`).
  Tests that need a database or a browser-like environment have not been
  tried. Run by ps5-worker's own application instead of a payload, the
  suite takes 2 minutes, and `ps5-tsc` checks the types of 12 projects of
  the workspace in under a minute. `ps5-vitest` (`cli/README.md`) now
  does the sending and the running in one command: the same application
  gave the same pass counts through it, and a run of one folder with
  nothing changed took 3.0 s.
- Node does not trust the environment on the console. A payload runs
  with a real user id of 1 and an effective one of 0, which Node takes
  for a set-uid program, so `TMPDIR`, `NODE_OPTIONS` and the home
  directory are ignored, and `os.tmpdir()` answers `/tmp`, which the
  console does not have. To fix in the Node patch
  (`src/node_credentials.cc`); until then
  `cli/console/tmpdir-preload.cjs`.
- What four threads still lose: they do 1.4 to 1.9 times the work of
  one. The kit's lock is part of it.
- What exactly the console charges for a mapping that stands alone, and
  whether mappings outside the 6.8 GiB window come out of the same
  total.
- How to hold the console's fast state on purpose. The console has two
  speeds, and what switches them is a registered application being
  open (measured 2026-12-25, see `tests/workspace/README.md` and probe
  30 in ps5-worker's `probes/RESULTS.md`). With nothing open, memory
  reads are seven to eight times slower than the PC's; with another
  homebrew application open behind the home screen they are three to
  four and a half times faster, and the 341 tests below take 1.9 s
  instead of 4.6 s. The speed does not drop at once when the
  application is closed. The status the daemon reports (800 MHz,
  temperatures) does not tell the states apart. Not measured: whether
  any application does it, how long the speed lasts after closing, and
  what it costs in fan noise and power.
- How a Node.js on the console starts other programs. `execve` is
  refused, so `child_process` fails (with `ENOSYS`, before any child is
  created; see `tests/node/README.md`); `fork` alone and worker threads
  work.
- A `node_modules` laid out with symbolic links (pnpm) cannot be copied
  to `/data` as it is.

## Scope

No exploits, no jailbreak development, nothing related to piracy.

## License

The files written for this repository are under the MIT license (see
`LICENSE`). The patches change libuv, Node.js and V8, which keep their
own licenses. mimalloc (MIT license, Microsoft) is not in this
repository: `kit/get-mimalloc.sh` downloads it, and a program built
with the kit carries it.
