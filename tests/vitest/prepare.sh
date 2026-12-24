#!/usr/bin/env bash
# prepare.sh <output.tar.gz>
#
# Run on a PC, from this directory. Installs the demo's dependencies,
# swaps the bundler's native part for its WebAssembly build, and packs
# the result as one archive for the console.
#
# What it changes under node_modules, and why:
#   - adds @rolldown/binding-wasm32-wasi (same version as rolldown): the
#     console cannot load a Linux .node file;
#   - removes the Linux native parts of rolldown and lightningcss, so the
#     archive carries nothing that cannot load;
#   - lets PS5_WASM_MAX_PAGES lower the ceiling of the bundler's shared
#     WebAssembly memory (stock: 65536 pages, 4 GiB, reserved at once).
#   - leaves node_modules/.bin out: it holds symbolic links, and /data
#     has none.
set -eu
OUT="${1:?usage: prepare.sh <output.tar.gz>}"
cd "$(dirname "$0")"

npm install --no-audit --no-fund
V="$(node -p "require('./node_modules/rolldown/package.json').version")"
npm install --no-audit --no-fund --no-save --force "@rolldown/binding-wasm32-wasi@$V"

rm -rf node_modules/@rolldown/binding-linux-* node_modules/lightningcss-linux-* \
       node_modules/.vite
if find node_modules -name '*.node' | grep -q .; then
  echo "native parts left in node_modules:"; find node_modules -name '*.node'; exit 1
fi

L=node_modules/@rolldown/binding-wasm32-wasi/rolldown-binding.wasi.cjs
# The loader's indentation differs between rolldown versions (a tab in
# 1.6.0, two spaces in 1.0.0-rc.10).
sed -i -E 's/^([[:space:]]+)maximum: 65536,$/\1maximum: Number(process.env.PS5_WASM_MAX_PAGES) || 65536,/' "$L"
grep -q 'PS5_WASM_MAX_PAGES' "$L" || { echo "the loader changed: $L has no 'maximum: 65536' line"; exit 1; }

# The same settings as on the console, so a failure shows here first.
PS5_WASM_MAX_PAGES=16384 node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-isolate
rm -rf node_modules/.vite

tar -czf "$OUT" --exclude='./node_modules/.bin' --exclude='./prepare.sh' .
echo "packed $OUT"
