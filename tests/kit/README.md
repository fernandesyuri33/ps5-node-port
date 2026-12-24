# Tests of the kit

## On a PC

```bash
kit/get-mimalloc.sh      # once; without it the allocator test is skipped
tests/kit/pc/run.sh
```

Builds the kit's C sources with the PC's compiler and the same `--wrap`
flags `ps5-cc` uses, and runs:

| Line | What it checks |
| --- | --- |
| retries and address wishes | `retry.c` with `fake-sdk.c`, a stand-in for the SDK whose `mprotect` refuses executable requests a set number of times: a refused request is repeated and passes, gives up after 51 calls, other errors and non-executable requests are not repeated, an address wish is dropped, a `MAP_FIXED` address is kept |
| address wishes kept on request | the same with `PS5_VM_KEEP_HINTS=1` |
| lock under eight threads | `stress.c`: 8 threads, 20,000 rounds each of map, protect, unmap |
| lock under the thread sanitizer | the same, built with `-fsanitize=thread` |
| counter of mapped pieces | `track.c` against `ps5-vmtrack.c`, built with the address and undefined-behaviour sanitizers |
| allocator | `../malloc.c` with mimalloc, `ps5-malloc.c` and `ps5-vmlock.c` |

The allocator line runs with `PS5_VM_KEEP_HINTS=1`. mimalloc recognises
a block larger than its reserve as its own only below 48 TiB; Linux
places a mapping without a wish above that, the console never does.

Last run, 2026-12-24: 6 of 6 ok.

`tests/kit/exports.sh` needs the SDK and a built kit. It links a small
program with `-rdynamic` through `ps5-cc` and reads the result with
`readelf`: the program's own function is not exported, and with
`PS5_KEEP_EXPORTS=1` it is. Last run, 2026-12-24: 2 of 2 ok.

## On the console

`vmlock.c` and `malloc.c` are built with `kit/bin/ps5-cc` and run once
each as a payload (with ps5-worker: `ps5ctl.py exec vmlock.elf`). They
make each call a few times, not in a loop until something breaks.

```bash
kit/bin/ps5-cc -O2 -Wall -o vmlock.elf tests/kit/vmlock.c
kit/bin/ps5-cc -O2 -Wall -o malloc.elf tests/kit/malloc.c
```

| Test | Result on the console, 2026-12-24 |
| --- | --- |
| `vmlock.c`: executable memory mapped and run from the main thread, four threads each mapping, touching and releasing 1 MiB | all ok, exit 0 |
| `malloc.c`: 18 checks of the allocator: the basic calls, 32-byte alignment of every size, blocks that come from the console's allocator, blocks freed by another thread, large blocks | 0 checks failed, exit 0 |
