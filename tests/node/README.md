# Node.js on the console

`tour.js` is a first tour of Node on the console: 18 short checks, one
line each, with a 60 second guard. `crypto-tour.js` is a second one, 12
checks for what OpenSSL and ICU add: hashes, ciphers, signatures, key
derivation, WebCrypto, `Intl`, TLS and HTTPS. Neither starts a process
or sends a signal. `tour-result.txt` and `crypto-tour-result.txt` are
their outputs on the console, each run once.

## How a Node payload gets its arguments

A payload is started with no arguments and no environment. The patched
`node_main.cc` reads them from a text file on the console,
`/data/ps5-node/args`: one argument per line, in order, the script path
included. Lines that start with `--ps5-` are for the launcher:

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

One file for the whole console means one Node job at a time. Passing
arguments per job is open.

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
- A run takes about 21 s end to end, nearly all of it sending the
  126 MB ELF to the console; the scripts themselves take 1.5 s and
  0.7 s.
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

Not measured: the inspector, npm packages, long runs, memory growth,
many workers, HTTPS under load.

## Starting a process

`spawn-once.js` calls `child_process.spawn` once, on an ELF built for
the console. Run once:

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

Not run, on purpose: sending signals.
