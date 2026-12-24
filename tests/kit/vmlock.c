/* SPDX-License-Identifier: MIT */

/* Small check of the kit's memory lock (kit/src/ps5-vmlock.c) on the
   console. Every call is made once: this checks that the lock path works,
   it is not a stress test. The main thread maps executable memory and
   runs a function from it; four threads each map, touch and release one
   plain megabyte. Build with ps5-cc and run with the worker's `exec`. */

#include <sys/mman.h>

#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>

/* mov eax, 42; ret */
static const unsigned char kCode[] = {0xb8, 0x2a, 0x00, 0x00, 0x00, 0xc3};

static void *plain_megabyte(void *arg) {
  size_t len = 1 << 20;
  char *p = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON,
                 -1, 0);

  if (p == MAP_FAILED) return (void *)1;
  memset(p, (int)(long)arg, len);
  if (p[len - 1] != (char)(long)arg) return (void *)2;
  if (madvise(p, len, MADV_FREE) != 0) return (void *)3;
  if (munmap(p, len) != 0) return (void *)4;
  return NULL;
}

int main(void) {
  int failed = 0;

  unsigned char *code = mmap(NULL, 4096, PROT_READ | PROT_WRITE | PROT_EXEC,
                             MAP_PRIVATE | MAP_ANON, -1, 0);
  if (code == MAP_FAILED) {
    printf("FAIL map executable: errno %d\n", errno);
    return 1;
  }
  memcpy(code, kCode, sizeof(kCode));
  int got = ((int (*)(void))code)();
  printf("%s run from read-write-execute memory: %d\n",
         got == 42 ? "ok" : "FAIL", got);
  failed += got != 42;

  int rc = mprotect(code, 4096, PROT_READ | PROT_EXEC);
  got = rc == 0 ? ((int (*)(void))code)() : -1;
  printf("%s run after changing to read-execute: rc %d errno %d value %d\n",
         got == 42 ? "ok" : "FAIL", rc, rc ? errno : 0, got);
  failed += got != 42;

  errno = 0;
  void *bad = mmap(NULL, 0, PROT_READ, MAP_PRIVATE | MAP_ANON, -1, 0);
  int ok = bad == MAP_FAILED && errno == EINVAL;
  printf("%s a refused mapping keeps its errno: %d\n", ok ? "ok" : "FAIL",
         errno);
  failed += !ok;

  rc = munmap(code, 4096);
  printf("%s release: rc %d\n", rc == 0 ? "ok" : "FAIL", rc);
  failed += rc != 0;

  pthread_t threads[4];
  int started = 0;
  for (long i = 0; i < 4; i++) {
    if (pthread_create(&threads[i], NULL, plain_megabyte, (void *)(i + 1)) != 0)
      break;
    started++;
  }
  int thread_failures = 0;
  for (int i = 0; i < started; i++) {
    void *result;
    pthread_join(threads[i], &result);
    thread_failures += result != NULL;
  }
  ok = started == 4 && thread_failures == 0;
  printf("%s four threads, one megabyte each: started %d, failed %d\n",
         ok ? "ok" : "FAIL", started, thread_failures);
  failed += !ok;

  printf("%s\n", failed ? "FAILED" : "all ok");
  return failed != 0;
}
