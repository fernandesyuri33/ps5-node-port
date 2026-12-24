#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Checks on the PC that ps5-cc leaves the program's own functions out of the
# dynamic symbol table even when the build asks for -rdynamic, and keeps them
# with PS5_KEEP_EXPORTS=1. Needs PS5_PAYLOAD_SDK and a built kit (make -C kit).
#
#   tests/kit/exports.sh
set -u
: "${PS5_PAYLOAD_SDK:?set PS5_PAYLOAD_SDK to the payload SDK directory}"
HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="${KIT:-${HERE}/../../kit}"
OUT="$(mktemp -d)"
trap 'rm -rf "${OUT}"' EXIT

cat > "${OUT}/t.c" <<'SRC'
#include <stdio.h>
int port_test_own_function(int x) { return x * 3; }
int main(int argc, char **argv) { printf("%d\n", port_test_own_function(argc)); return 0; }
SRC

exported() {
  readelf --dyn-syms -W "$1" | grep -c ' port_test_own_function$'
}

FAILED=0
"${KIT}/bin/ps5-cc" -O1 -rdynamic -Wl,--export-dynamic -o "${OUT}/plain.elf" "${OUT}/t.c" || exit 1
PS5_KEEP_EXPORTS=1 "${KIT}/bin/ps5-cc" -O1 -rdynamic -o "${OUT}/keep.elf" "${OUT}/t.c" || exit 1
if [[ "$(exported "${OUT}/plain.elf")" == 0 ]]; then
  echo "ok    -rdynamic dropped: the program's function is not exported"
else
  echo "FAIL  the program's function is exported although -rdynamic should be dropped"
  FAILED=1
fi
if [[ "$(exported "${OUT}/keep.elf")" == 1 ]]; then
  echo "ok    PS5_KEEP_EXPORTS=1 keeps -rdynamic"
else
  echo "FAIL  PS5_KEEP_EXPORTS=1 did not keep the export"
  FAILED=1
fi
exit "${FAILED}"
