# ps5-node-port

An attempt to run Node.js on a PlayStation 5 as a payload, built with the
[PS5 payload SDK](https://github.com/ps5-payload-dev/sdk). It starts from a
console that is already unlocked; nothing here unlocks one.

**Status: Node.js 24.11.1 runs on the console, with crypto, HTTPS and
`Intl` (2026-12-24).** The build with OpenSSL and ICU passed 18 of 18
checks of a first tour (files, streams, zlib, TCP and HTTP on loopback,
`fetch`, DNS, a worker thread, WebAssembly, ES modules) and 12 of 12 of
a second one (hashes, ciphers, signatures, WebCrypto, `Intl`, TLS, and
an HTTPS request to the internet). It is not a usable Node yet: it
cannot start other programs, arguments reach it through one file on the
console, and no real package or test suite has run on it.

It is the companion of [ps5-worker](https://github.com/fernandesyuri33/ps5-worker),
which runs jobs on the console for agents on a PC and holds the probes
and the measurements this port is based on (`probes/RESULTS.md` and
phase 7 of `ROADMAP.md` there).

## What is here

| Path | What it is |
| --- | --- |
| `kit/` | A compiler wrapper for the SDK (`bin/ps5-cc`, `bin/ps5-c++`), a replacement for the SDK's system call stubs, a stand-in `<malloc.h>`, and `configure-node.sh` |
| `patches/libuv-1.51.0.patch` | Changes to libuv 1.51.0 (tag `v1.51.0`) |
| `patches/node-24.11.1.patch` | Changes to the Node.js 24.11.1 source tree: the same libuv changes, two gyp files, five V8 files, and a `main` that reads its arguments from a file |
| `tests/libuv/` | How libuv's own tests were run on the console, the list that was run, and the verdict per test |
| `samples/v8-hello/` | The first V8 program that ran on the console, how to build it, and its output |
| `tests/node/` | Two tours of Node on the console (the basics; crypto, `Intl` and HTTPS), their results, and how a Node payload gets its arguments |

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
- Node 24.11.1 runs: see `tests/node/README.md` for the checks, the
  timings against a PC and what was left out on purpose.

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
make -C kit                      # builds kit/lib: the stubs and a few stand-ins
```

libuv alone:

```bash
git clone --branch v1.51.0 https://github.com/libuv/libuv.git
cd libuv && git apply ../patches/libuv-1.51.0.patch
$PS5_PAYLOAD_SDK/bin/prospero-cmake -S . -B build -DLIBUV_BUILD_SHARED=OFF
cmake --build build --target uv_a
```

Link programs that use it with `kit/bin/ps5-cc`, so the replacement
stubs come first.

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
- The whole build takes hours on a desktop PC and several GB of disk.

## Open questions

- A real package with its tests: nothing from npm has run on the
  console yet.
- How a Node.js on the console starts other programs. `execve` is
  refused, so stock `child_process` fails (tried once, see
  `tests/node/README.md`); `fork` and worker threads work.
- Arguments and environment per job, instead of one file on the console.
- A `node_modules` laid out with symbolic links (pnpm) cannot be copied
  to `/data` as it is.

## Scope

No exploits, no jailbreak development, nothing related to piracy.

## License

The files written for this repository are under the MIT license (see
`LICENSE`). The patches change libuv, Node.js and V8, which keep their
own licenses.
