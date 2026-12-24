#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Builds the kit's C sources with the PC's compiler and runs the tests that
# do not need the console. The allocator test needs the mimalloc source
# (kit/get-mimalloc.sh) and is skipped without it.
#
#   tests/kit/pc/run.sh
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="${HERE}/../../../kit"
OUT="$(mktemp -d)"
trap 'rm -rf "${OUT}"' EXIT
CC="${CC:-gcc}"
VM_WRAPS="-Wl,--wrap=mmap,--wrap=munmap,--wrap=mprotect,--wrap=madvise,--wrap=dlopen,--wrap=dlsym,--wrap=dlclose,--wrap=dladdr"
MALLOC_WRAPS="-Wl,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free,--wrap=posix_memalign,--wrap=aligned_alloc,--wrap=malloc_usable_size"
FAILED=0

step() {
  local name="$1"
  shift
  if "$@" > "${OUT}/log" 2>&1; then
    echo "ok    ${name}: $(tail -n 1 "${OUT}/log")"
  else
    echo "FAIL  ${name}"
    sed 's/^/      /' "${OUT}/log"
    FAILED=1
  fi
}

build() {
  local out="$1"
  shift
  if ! "${CC}" -Wall -D_GNU_SOURCE "$@" -o "${OUT}/${out}" > "${OUT}/log" 2>&1; then
    echo "FAIL  build of ${out}"
    sed 's/^/      /' "${OUT}/log"
    FAILED=1
    return 1
  fi
}

build retry -O2 "${HERE}/retry.c" "${HERE}/fake-sdk.c" "${KIT}/src/ps5-vmlock.c" ${VM_WRAPS} -lpthread -ldl &&
  step "retries and address wishes" "${OUT}/retry" &&
  step "address wishes kept on request" env PS5_VM_KEEP_HINTS=1 "${OUT}/retry" keep

build stress -O2 "${HERE}/stress.c" "${KIT}/src/ps5-vmlock.c" ${VM_WRAPS} -lpthread -ldl &&
  step "lock under eight threads" "${OUT}/stress"

build stress-tsan -O1 -g -fsanitize=thread "${HERE}/stress.c" "${KIT}/src/ps5-vmlock.c" ${VM_WRAPS} -lpthread -ldl &&
  step "lock under the thread sanitizer" "${OUT}/stress-tsan"

build track -O1 -g -fsanitize=address,undefined "${HERE}/track.c" "${KIT}/src/ps5-vmtrack.c" &&
  step "counter of mapped pieces" "${OUT}/track"

MIMALLOC="${MIMALLOC_DIR:-${KIT}/third_party/mimalloc-2.5.6}"
if [[ -f "${MIMALLOC}/src/static.c" ]]; then
  # The same settings as kit/Makefile. PS5_VM_KEEP_HINTS: mimalloc knows a
  # block larger than its reserve as its own only below 48 TiB. Its address
  # wishes keep such blocks there on Linux, which otherwise places them
  # higher; the console has no address that high.
  "${CC}" -O2 -DNDEBUG -DMI_TLS_PTHREAD '-DMI_PRIM_THREAD_ID=(uintptr_t)pthread_self' \
    -DMI_MAX_ALIGN_SIZE=32 '-DMI_DEFAULT_ARENA_RESERVE=256L*1024L' \
    -I "${MIMALLOC}/include" -c "${MIMALLOC}/src/static.c" -o "${OUT}/mimalloc.o" > "${OUT}/log" 2>&1 &&
    build malloc -O2 -I "${MIMALLOC}/include" "${HERE}/../malloc.c" "${KIT}/src/ps5-malloc.c" \
      "${KIT}/src/ps5-vmlock.c" "${OUT}/mimalloc.o" ${MALLOC_WRAPS} ${VM_WRAPS} -lpthread -ldl &&
    step "allocator" env PS5_VM_KEEP_HINTS=1 "${OUT}/malloc"
else
  echo "skip  allocator: no mimalloc source in ${MIMALLOC}"
fi

exit "${FAILED}"
