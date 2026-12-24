/* SPDX-License-Identifier: MIT */

/* Checks the allocator the kit links in (kit/src/ps5-malloc.c): the basic
   calls, blocks that come from the system's own allocator, blocks freed
   by a thread other than the one that made them, and large blocks.
   Runs on the PC (built with the same --wrap flags) and on the console
   (built with kit/bin/ps5-cc). Prints one line per check and exits with
   the number of failed checks. */

#include <limits.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <malloc.h>

/* From mimalloc; declared here so the test needs no mimalloc header. */
_Bool mi_is_in_heap_region(const void *block);

static int failed;

static void check(const char *name, int ok) {
  printf("%s: %s\n", name, ok ? "ok" : "FAILED");
  fflush(stdout);
  if (!ok) failed++;
}

static void at_exit(void) {
  fprintf(stderr, "exit handlers are running\n");
  fflush(stderr);
}

static char *format(const char *text, ...) {
  char *out = NULL;
  va_list args;
  va_start(args, text);
  if (vasprintf(&out, text, args) < 0) out = NULL;
  va_end(args);
  return out;
}

enum { kThreads = 4, kRounds = 20000, kSlots = 256 };

static void *slots[kSlots];
static pthread_mutex_t slot_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_barrier_t gate;
static uintptr_t thread_id[kThreads];

/* Each thread puts a fresh block in a shared slot and frees whatever was
   there, which another thread usually made. */
static void *swap_blocks(void *arg) {
  long id = (long)arg;
  unsigned seed = (unsigned)id * 2654435761u + 1;
  long bad = 0;
  thread_id[id] = (uintptr_t)pthread_self();
  pthread_barrier_wait(&gate);
  for (int round = 0; round < kRounds; round++) {
    seed = seed * 1103515245u + 12345u;
    size_t size = 16 + (seed >> 8) % 6000;
    unsigned char *block = malloc(size);
    if (block == NULL) {
      bad++;
      continue;
    }
    memset(block, (int)(size & 0xff), size);
    int slot = (int)((seed >> 20) % kSlots);
    pthread_mutex_lock(&slot_mutex);
    unsigned char *old = slots[slot];
    slots[slot] = block;
    pthread_mutex_unlock(&slot_mutex);
    if (old != NULL) {
      size_t old_size = malloc_usable_size(old);
      if (old_size < 16) bad++;
      free(old);
    }
  }
  return (void *)bad;
}

int main(void) {
  /* Set here, as a launcher would: the kit has to notice it at exit and
     print its "ps5-malloc:" line (and "ps5-vm:" lines on the console). */
  setenv("PS5_VM_TRACE", "1", 1);

  /* mimalloc tells threads apart by pthread_self() in this kit, because
     the thread pointer register reads as zero on the console. */
  printf("thread pointer of main: %p, pthread_self: %p\n",
         __builtin_thread_pointer(), (void *)pthread_self());
  fflush(stdout);

  /* Basic calls. */
  char *small = malloc(100);
  printf("  small block at %p\n", (void *)small);
  check("malloc gives a block mimalloc knows",
        small != NULL && mi_is_in_heap_region(small));
  if (small == NULL) return 1;
  check("malloc_usable_size covers the request",
        malloc_usable_size(small) >= 100);
  memset(small, 'a', 100);
  small = realloc(small, 5000);
  int kept = small != NULL;
  for (int i = 0; kept && i < 100; i++) kept = small[i] == 'a';
  check("realloc keeps the content", kept);
  free(small);

  unsigned char *zeroed = calloc(1000, 7);
  int zero = zeroed != NULL;
  for (int i = 0; zero && i < 7000; i++) zero = zeroed[i] == 0;
  check("calloc gives zeroed memory", zero);
  free(zeroed);

  void *aligned = NULL;
  int rc = posix_memalign(&aligned, 4096, 10000);
  check("posix_memalign aligns to 4096",
        rc == 0 && aligned != NULL && ((uintptr_t)aligned & 4095) == 0);
  free(aligned);
  aligned = aligned_alloc(64, 640);
  check("aligned_alloc aligns to 64",
        aligned != NULL && ((uintptr_t)aligned & 63) == 0);
  free(aligned);
  free(NULL);
  check("free(NULL) returns", 1);

  /* Every block is aligned to 32 bytes: the PS5 compiler assumes it of
     anything that comes from malloc or operator new. Sizes 1 to 5000, and
     a few larger ones, eight live blocks of each. */
  int misaligned = 0;
  size_t first_bad = 0;
  for (size_t size = 1; size <= 5000 + 12; size++) {
    static const size_t large[12] = {8192,    12345,   65536,    100000,
                                     131072,  131073,  262144,   1000000,
                                     4194304, 5000001, 16777216, 40000000};
    size_t want = size <= 5000 ? size : large[size - 5001];
    void *held[8];
    for (int i = 0; i < 8; i++) {
      switch (i % 4) {
        case 0: held[i] = malloc(want); break;
        case 1: held[i] = calloc(1, want); break;
        case 2: held[i] = realloc(malloc(1), want); break;
        default: held[i] = aligned_alloc(16, want); break;
      }
      if (held[i] == NULL || ((uintptr_t)held[i] & 31) != 0) {
        if (misaligned == 0) first_bad = want;
        misaligned++;
      }
    }
    for (int i = 0; i < 8; i++) free(held[i]);
  }
  if (misaligned) printf("  %d blocks off, first at size %zu\n", misaligned, first_bad);
  check("every block is aligned to 32 bytes", misaligned == 0);

  /* Blocks made inside the system's C library. */
  char *copy = strdup("made by the system's strdup");
  int foreign = copy != NULL && !mi_is_in_heap_region(copy);
  printf("  strdup block at %p, %s\n", (void *)copy,
         foreign ? "from the system's allocator" : "from mimalloc");
  check("strdup block is readable",
        copy != NULL && strcmp(copy, "made by the system's strdup") == 0);
  check("malloc_usable_size works on it",
        copy != NULL && malloc_usable_size(copy) >= 28);
  copy = realloc(copy, 4000);
  check("realloc works on it",
        copy != NULL && strncmp(copy, "made by the system's", 20) == 0);
  free(copy);
  check("free works on it", 1);

  char *where = getcwd(NULL, 0);
  check("getcwd(NULL) block frees", where != NULL);
  free(where);
  char *full = realpath("/", NULL);
  check("realpath(NULL) block frees", full != NULL);
  free(full);
  char *text = format("%d and %s", 42, "text");
  check("vasprintf block frees", text != NULL && strcmp(text, "42 and text") == 0);
  free(text);

  /* Large blocks: one that fits the allocator's own reserve and one that
     is larger than it. Only a few pages of each are written. */
  size_t sizes[2] = {(size_t)20 << 20, (size_t)300 << 20};
  for (int i = 0; i < 2; i++) {
    unsigned char *big = malloc(sizes[i]);
    int ok = big != NULL;
    if (ok) {
      big[0] = 1;
      big[sizes[i] / 2] = 2;
      big[sizes[i] - 1] = 3;
      ok = big[0] == 1 && big[sizes[i] / 2] == 2 && big[sizes[i] - 1] == 3 &&
           malloc_usable_size(big) >= sizes[i];
    }
    printf("  %zu MiB block at %p\n", sizes[i] >> 20, (void *)big);
    check(i == 0 ? "20 MiB block" : "300 MiB block", ok);
    free(big);
  }

  /* Threads. */
  pthread_t threads[kThreads];
  long bad = 0;
  pthread_barrier_init(&gate, NULL, kThreads);
  for (long i = 0; i < kThreads; i++)
    pthread_create(&threads[i], NULL, swap_blocks, (void *)i);
  for (int i = 0; i < kThreads; i++) {
    void *result = NULL;
    pthread_join(threads[i], &result);
    bad += (long)result;
  }
  /* The threads have ended; the blocks they left behind are freed here. */
  for (int i = 0; i < kSlots; i++) free(slots[i]);
  check("four threads, blocks freed by another thread", bad == 0);

  int distinct = 1;
  for (int i = 0; i < kThreads; i++) {
    printf("  pthread_self of thread %d: %p\n", i, (void *)thread_id[i]);
    if (thread_id[i] == 0 || (thread_id[i] & 3) != 0) distinct = 0;
    if (thread_id[i] == (uintptr_t)pthread_self()) distinct = 0;
    for (int j = 0; j < i; j++)
      if (thread_id[i] == thread_id[j]) distinct = 0;
  }
  check("pthread_self values are distinct, not zero, low bits clear", distinct);

  printf("%d checks failed\n", failed);
  fflush(stdout);
  atexit(at_exit);
  return failed;
}
