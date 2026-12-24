# Node.js on the console

`tour.js` is a first tour of Node on the console: 18 short checks, one
line each, with a 60 second guard. It starts no process and sends no
signal. `tour-result.txt` is its output on the console, run once.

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
`kNoAdjustResourceLimits`. Neither opt-in line has been run on the
console yet.

One file for the whole console means one Node job at a time. Passing
arguments per job is open.

## Result of the first run

Firmware 14.10. Node 24.11.1 built without OpenSSL, ICU and the
inspector: a 79 MB ELF. With that build the argument file also carried
`--no-freeze-flags-after-init`; the page-size fix in the patch replaces
it.

- 16 of 18 checks pass. The two that fail (`globals`, `crypto module`)
  need the crypto module, which that build leaves out.
- The script starts 0.13 s after the process, with 70 MiB resident.
- `os` answers: 16 CPUs, 8.0 GiB, type `FreeBSD`, release
  `0.0-prototype`, an empty host name, load average zero;
  `os.userInfo()` and `os.homedir()` throw (no user database).
- A run takes about 15 s end to end, nearly all of it sending the 79 MB
  ELF to the console.

Three timings against the same script under Node 24.11.1 on a desktop PC
(Linux x64), one run each, so read them as an order of magnitude:

| Check | Console | PC |
| --- | --- | --- |
| `fib(35)` | 132 ms | 103 ms |
| sort of 1,000,000 numbers | 110 ms | 80 ms |
| JSON round trip, 5.7 MiB | 229 ms | 92 ms |

Not run, on purpose: anything that starts a process (`child_process`),
sends a signal, or Node's default start-up with signal handlers and the
raised open-file limit.
