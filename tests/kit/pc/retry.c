/* SPDX-License-Identifier: MIT */

/* PC test of what kit/src/ps5-vmlock.c does around a call: repeating an
   executable request the SDK refused, and dropping the address wish of a
   mapping. Linked with fake-sdk.c. With the argument "keep" it expects
   PS5_VM_KEEP_HINTS to be set and checks that the wish is passed on. */

#define _GNU_SOURCE
#include <sys/mman.h>

#include <errno.h>
#include <stdio.h>
#include <string.h>

extern int fake_refuse_left, fake_protect_calls;
extern void *fake_last_map_address;

static int failed;

static void check(const char *what, int ok) {
  printf("%s %s\n", ok ? "ok  " : "FAIL", what);
  if (!ok) failed++;
}

int main(int argc, char **argv) {
  int keep = argc > 1 && strcmp(argv[1], "keep") == 0;
  void *wish = (void *)0x600000000000;
  int flags = MAP_PRIVATE | MAP_ANONYMOUS;
  char *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, flags, -1, 0);
  int rc;

  check("a mapping without a wish works", page != MAP_FAILED);

  fake_refuse_left = 3;
  fake_protect_calls = 0;
  rc = mprotect(page, 4096, PROT_READ | PROT_EXEC);
  check("refused three times: succeeds at the fourth call",
        rc == 0 && fake_protect_calls == 4);

  fake_refuse_left = 1000;
  fake_protect_calls = 0;
  errno = 0;
  rc = mprotect(page, 4096, PROT_READ | PROT_EXEC);
  check("always refused: gives up after 51 calls with EPERM",
        rc == -1 && errno == EPERM && fake_protect_calls == 51);

  fake_protect_calls = 0;
  rc = mprotect(page, 4096, PROT_READ);
  check("not executable: one call", rc == 0 && fake_protect_calls == 1);

  fake_refuse_left = 0;
  fake_protect_calls = 0;
  errno = 0;
  rc = mprotect((void *)1, 4096, PROT_READ | PROT_EXEC);
  check("another error on an executable request: one call, error kept",
        rc == -1 && errno == EINVAL && fake_protect_calls == 1);

  char *wished = mmap(wish, 4096, PROT_READ | PROT_WRITE, flags, -1, 0);
  if (keep) {
    check("PS5_VM_KEEP_HINTS: the wish reaches the system",
          wished != MAP_FAILED && fake_last_map_address == wish);
  } else {
    check("the wish is dropped",
          wished != MAP_FAILED && fake_last_map_address == NULL);
  }

  char *fixed = mmap(page, 4096, PROT_READ | PROT_WRITE, flags | MAP_FIXED,
                     -1, 0);
  check("a MAP_FIXED address is kept",
        fixed == page && fake_last_map_address == (void *)page);

  printf("%d checks failed\n", failed);
  return failed != 0;
}
