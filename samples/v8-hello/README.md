# v8-hello

A small V8 embedder: it starts V8, runs a dozen short scripts (arithmetic,
strings, JSON, a regular expression, a loop, allocation, BigInt, typed
arrays, a WebAssembly module) and prints one line per step, so that a
crash says how far it got. It was the first V8 program on the console.

`build.sh <name> '<v8 flags>'` builds `v8_hello_<name>.elf` against the V8
libraries of a patched Node.js build. The ELF is sent to the console as an
ordinary payload.

## Output on the console

Firmware 14.10, V8 13.6.233.10 from Node 24.11.1, built with the JIT, run
once. `--no-freeze-flags-after-init` stood in for the page-size fix that
is now in the patch.

```
stage: start
page size    16384
v8 version   13.6.233.10-node.28
flags        --no-freeze-flags-after-init
stage: platform
stage: initialize
stage: isolate
stage: context
stage: scripts
add          2
string       Hello, ps5
json         {"a":[2,4,6]}
regexp       34
loop         832040 in 15 ms
alloc        200000 objects
bigint       1267650600228229401496703205376
typed        1572864
date         string
wasm         42
stage: heap
heap used    32211 KiB of 51808 KiB, limit 1592 MiB
stage: dispose
done, 0 failed
```

With `--jitless` the same run takes 122 ms for the loop (`fib(30)`) and
the WebAssembly step fails, as it should: `--jitless` removes WebAssembly.
