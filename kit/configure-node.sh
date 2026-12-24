#!/usr/bin/env bash
# Configure a Node.js source tree for the PS5. Run from the Node.js tree.
set -e
PORT="$(dirname "$(realpath "${BASH_SOURCE[0]}")")"
: "${PS5_PAYLOAD_SDK:?set PS5_PAYLOAD_SDK to the payload SDK directory}"
export GYP_DEFINES="host_os=linux"
export CC="${PORT}/bin/ps5-cc" CXX="${PORT}/bin/ps5-c++" AR="${PS5_PAYLOAD_SDK}/bin/llvm-ar"
export CC_host=clang CXX_host=clang++ AR_host=ar
# Pass --without-ssl --without-intl for the smaller build that first ran
# on the console (no crypto, no TLS, no Intl).
exec python3 configure.py --dest-os=freebsd --dest-cpu=x64 --cross-compiling \
  --without-inspector \
  --without-node-snapshot --without-node-code-cache \
  --without-npm --without-corepack --without-amaro --without-sqlite "$@"
