/* SPDX-License-Identifier: MIT */

/* Sends the C allocation calls of a program built with this kit to
   mimalloc, linked into the program, instead of the console's C library.

   Why: the console's malloc is fine with one thread and collapses with
   more. Measured on the console (probes/p27_malloc.c in ps5-worker): one
   malloc and free of 64 bytes takes 0.26 microseconds with one thread,
   35 with two and 117 with four. Node allocates all the time from every
   thread, so every extra worker thread made the whole program slower.

   How: ps5-cc links with -Wl,--wrap= for each name below, so a call to
   malloc in the program lands in __wrap_malloc here. The console's own
   libraries are not relinked: they keep their allocator, and some of
   their functions hand the program a block the program must free
   (strdup, realpath, getcwd, vasprintf, ...). free, realloc and
   malloc_usable_size therefore ask mimalloc whether a block is its own,
   and pass every other block on to the console's function. (mimalloc
   knows a block larger than its reserve as its own only below 48 TiB;
   the console has no address that high.)

   mimalloc is built with MI_TLS_PTHREAD: its per-thread pointer lives in
   a pthread key. The compiler's own thread-local storage on this target
   allocates with malloc on a thread's first use, which would come back
   here and never end.

   Every block is aligned to 32 bytes. The compiler for this target takes
   that for granted (__STDCPP_DEFAULT_NEW_ALIGNMENT__ is 32, and the
   console's malloc does it), and writes a fresh object with 32-byte
   aligned vector instructions; a block aligned to 16 faults there.
   mimalloc is built with MI_MAX_ALIGN_SIZE=32, which aligns every block of
   32 bytes or more, and requests below 32 bytes are raised to 32 here.

   Memory mimalloc no longer needs is handed back with MADV_FREE, not
   with its usual MADV_DONTNEED. On the console neither call empties the
   pages, and after either one the next write to them is four times
   slower; MADV_DONTNEED costs more (11.8 ms against 7.3 ms for 256 MiB,
   probe 28 in ps5-worker) and MADV_FREE is the one that lets the kernel
   take the pages when it needs them.

   With PS5_VM_TRACE set in the environment when the program exits, prints
   how many blocks from the console's allocator passed through and how
   much memory mimalloc had mapped for use at its peak. It maps 256 MiB
   at a time, so that is not what the program wrote to. */

#include <stdatomic.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>

#include <mimalloc.h>

void *__real_realloc(void *, size_t);
void __real_free(void *);
size_t __real_malloc_usable_size(const void *);

static atomic_ulong foreign_freed;
static atomic_ulong foreign_resized;
static atomic_ulong foreign_sized;

static void malloc_report(void) {
  if (getenv("PS5_VM_TRACE") == NULL) return;
  size_t peak_commit = 0;
  size_t current_commit = 0;
  mi_process_info(NULL, NULL, NULL, NULL, NULL, &current_commit, &peak_commit,
                  NULL);
  fprintf(stderr,
          "ps5-malloc: blocks from the console's allocator: %lu freed, "
          "%lu resized, %lu sized; mimalloc mapped %zu KiB at its peak\n",
          atomic_load(&foreign_freed), atomic_load(&foreign_resized),
          atomic_load(&foreign_sized), peak_commit / 1024);
}

__attribute__((constructor)) static void malloc_init(void) {
  mi_option_set(mi_option_purge_decommits, 0);
  atexit(malloc_report);
}

enum { kAlignment = 32 };

static inline size_t at_least_aligned(size_t size) {
  return size < kAlignment ? kAlignment : size;
}

void *__wrap_malloc(size_t size) { return mi_malloc(at_least_aligned(size)); }

void *__wrap_calloc(size_t count, size_t size) {
  size_t total;
  if (__builtin_mul_overflow(count, size, &total)) return mi_calloc(count, size);
  return mi_zalloc(at_least_aligned(total));
}

void *__wrap_realloc(void *block, size_t size) {
  if (block == NULL || mi_is_in_heap_region(block))
    return mi_realloc(block, at_least_aligned(size));
  atomic_fetch_add_explicit(&foreign_resized, 1, memory_order_relaxed);
  return __real_realloc(block, size);
}

void __wrap_free(void *block) {
  if (block == NULL) return;
  if (mi_is_in_heap_region(block)) {
    mi_free(block);
    return;
  }
  atomic_fetch_add_explicit(&foreign_freed, 1, memory_order_relaxed);
  __real_free(block);
}

int __wrap_posix_memalign(void **out, size_t alignment, size_t size) {
  if (alignment < kAlignment) alignment = kAlignment;
  return mi_posix_memalign(out, alignment, at_least_aligned(size));
}

void *__wrap_aligned_alloc(size_t alignment, size_t size) {
  if (alignment < kAlignment) alignment = kAlignment;
  return mi_aligned_alloc(alignment, at_least_aligned(size));
}

size_t __wrap_malloc_usable_size(const void *block) {
  if (block == NULL) return 0;
  if (mi_is_in_heap_region(block)) return mi_usable_size(block);
  atomic_fetch_add_explicit(&foreign_sized, 1, memory_order_relaxed);
  return __real_malloc_usable_size(block);
}
