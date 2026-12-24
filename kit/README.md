# The kit

What a program needs, beyond the PS5 payload SDK, to behave on the
console like a program on FreeBSD. Everything is added at link time by
`bin/ps5-cc` and `bin/ps5-c++`; the SDK itself is not changed.

```bash
export PS5_PAYLOAD_SDK=/path/to/ps5-payload-sdk
./get-mimalloc.sh        # once: downloads mimalloc 2.5.6 and checks its hash
make                     # builds lib/
bin/ps5-cc -O2 -o hello.elf hello.c
```

## What `ps5-cc` links in

| Piece | Source | Why |
| --- | --- | --- |
| System call stubs | `src/ps5-syscalls.S` | 233 of the SDK's functions return the error number instead of `-1` with `errno` set |
| Lock and retry around memory mapping and library loading | `src/ps5-vmlock.c` | The SDK makes memory executable, and loads libraries, through kernel helpers that two threads must not use at once; a request can also be refused by mistake (`EPERM`) and passes when repeated |
| Address wishes dropped | `src/ps5-vmlock.c` | A mapping at an address of the program's choice, away from the others, costs a process far more of its 6.8 GiB than its size. The console places every mapping itself unless `MAP_FIXED` is given |
| Allocator | `src/ps5-malloc.c`, mimalloc | The console's `malloc` gets over a hundred times slower when a second thread uses it |
| Missing functions | `src/ps5-missing.c` | A few functions the SDK declares and does not have |
| Empty `libm`, `libutil`, `libkvm` | | Build files written for FreeBSD ask for them |
| `<malloc.h>` | `include/` | The SDK has none |
| `-rdynamic` dropped | `bin/ps5-cc` | The SDK's start-up code looks up each imported function by walking the program's own table of exported names. With `-rdynamic` that table holds every function of the program: Node spent 2.1 s there in every run |

On request, when linking:

| Variable at link time | Adds |
| --- | --- |
| `PS5_FAULT_REPORT=1` | `src/ps5-fault.c`: a fault prints the signal, the address, the registers and the return addresses on the stack, instead of the program just ending with code 137 |
| `PS5_VM_TRACK=1` | `src/ps5-vmtrack.c`: counts the separate pieces of mapped memory (the console has no `/proc`). It slows the program down |
| `PS5_NO_MIMALLOC=1` | Leaves the allocator out, to compare with the console's |
| `PS5_KEEP_EXPORTS=1` | Keeps `-rdynamic` and `--export-dynamic`, for a program that loads libraries which call back into it |

When the program runs:

| Variable in the program's environment | Effect |
| --- | --- |
| `PS5_VM_TRACE` | On exit, prints to stderr the number of mapping calls of each kind and the time in them, the retries, the time threads waited for the lock, how much was mapped at the end and at the peak, and how many mappings were refused. During the run, one line per retry and per refused mapping |
| `PS5_VM_KEEP_HINTS` | Passes address wishes on to the console, to compare |

## The allocator

mimalloc 2.5.6 (MIT licence, Microsoft) is downloaded by
`get-mimalloc.sh` into `third_party/`, which is not part of this
repository, and built into `lib/mimalloc.o` with the settings in
`Makefile`:

- every block is aligned to 32 bytes. The SDK's compiler takes that for
  granted for memory from `new` and writes fresh objects with 32-byte
  aligned instructions; with 16 a C++ program faults;
- threads are told apart with `pthread_self()`: the thread pointer
  register reads as zero on the console;
- address space is taken from the console 256 MiB at a time;
- memory no longer needed is handed back with `MADV_FREE`.

Leave mimalloc's own verbose output off (`MIMALLOC_VERBOSE`): a test
with it on misbehaved on the console and the cause was not followed up.
`PS5_VM_TRACE` gives the numbers instead.

The console's own libraries keep their allocator. `free`, `realloc` and
`malloc_usable_size` recognise a block that came from there and pass it
on.

## Tests

`../tests/kit/` has the tests: some run on a PC, two on the console.

The measurements behind each piece are in the ps5-worker repository
(`probes/RESULTS.md`): probes 22, 26, 27 and 28 and the sections on
Node.js that follow them.
