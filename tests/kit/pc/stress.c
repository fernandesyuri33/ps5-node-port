/* SPDX-License-Identifier: MIT */

/* PC stress test of kit/src/ps5-vmlock.c: eight threads map, protect,
   advise, look up a symbol and unmap, 20000 times each. Run it plain and
   under the thread sanitizer. Never run this on the console: there every
   call is a request to the kernel, and the kit's console test makes each
   one once. */

#define _GNU_SOURCE
#include <sys/mman.h>

#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <stdio.h>

enum { kThreads = 8, kRounds = 20000 };

static void *worker(void *arg) {
  long bad = 0;

  (void)arg;
  for (int i = 0; i < kRounds; i++) {
    size_t len = 4096 * (1 + (i % 7));
    char *p = mmap(NULL, len, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);

    if (p == MAP_FAILED) {
      bad++;
      continue;
    }
    p[0] = 1;
    if (mprotect(p, len, PROT_READ | PROT_EXEC) != 0) bad++;
    if (madvise(p, len, MADV_DONTNEED) != 0) bad++;
    if (i % 100 == 0 && dlsym(RTLD_DEFAULT, "printf") == NULL) bad++;
    if (munmap(p, len) != 0) bad++;
  }
  /* errno has to survive the unlock. */
  errno = 0;
  if (mmap(NULL, 0, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) !=
          MAP_FAILED ||
      errno != EINVAL) {
    bad++;
  }
  return (void *)bad;
}

int main(void) {
  pthread_t threads[kThreads];
  long bad = 0;

  for (int i = 0; i < kThreads; i++) {
    pthread_create(&threads[i], NULL, worker, NULL);
  }
  for (int i = 0; i < kThreads; i++) {
    void *result;

    pthread_join(threads[i], &result);
    bad += (long)result;
  }
  printf("%d threads x %d rounds, failures: %ld\n", kThreads, kRounds, bad);
  return bad != 0;
}
