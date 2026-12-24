#!/usr/bin/env bash
# build.sh <name> '<v8 flags>'  ->  v8_hello_<name>.elf
#
# Links v8_hello.cc against the V8 libraries of a Node.js tree built with
# the patch in this repository. Needs PS5_PAYLOAD_SDK and NODE_SRC (the
# Node.js source tree); NODE_OUT is its build directory if not $NODE_SRC/out.
#
#   build.sh jitless '--jitless'
#   build.sh jit ''
set -e
cd "$(dirname "$0")"
: "${PS5_PAYLOAD_SDK:?}" "${NODE_SRC:?}"
T="${NODE_OUT:-$NODE_SRC/out}/Release/obj.target/tools/v8_gypfiles"
../../kit/bin/ps5-c++ -std=gnu++20 -O2 -fno-rtti -fno-exceptions \
  -I "$NODE_SRC/deps/v8/include" -DV8_HELLO_DEFAULT_FLAGS="\"$2\"" \
  v8_hello.cc -o "v8_hello_$1.elf" -Wl,--start-group \
  "$T/libv8_snapshot.a" "$T/libv8_libplatform.a" \
  "$T/libv8_base_without_compiler.a" "$T/libv8_compiler.a" \
  "$T/libv8_initializers.a" "$T/libv8_initializers_slow.a" \
  "$T/libv8_libbase.a" "$T/libv8_zlib.a" "$T/libabseil.a" "$T/libhighway.a" \
  "$T/libsimdutf.a" -Wl,--end-group
