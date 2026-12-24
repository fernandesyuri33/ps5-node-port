/* SPDX-License-Identifier: MIT */

/* Stands in for the console's SDK in the PC tests of kit/src/ps5-vmlock.c:
   an mprotect that refuses executable requests a set number of times, the
   way the SDK does when its kernel helper loses a race, and an mmap that
   remembers the address it was asked for. */

#define _GNU_SOURCE
#include <sys/mman.h>
#include <sys/syscall.h>

#include <errno.h>
#include <unistd.h>

int fake_refuse_left;
int fake_protect_calls;
void *fake_last_map_address;

int mprotect(void *addr, size_t len, int prot) {
  fake_protect_calls++;
  if ((prot & PROT_EXEC) && fake_refuse_left > 0) {
    fake_refuse_left--;
    errno = EPERM;
    return -1;
  }
  return (int)syscall(SYS_mprotect, addr, len, prot);
}

void *mmap(void *addr, size_t len, int prot, int flags, int fd, off_t offset) {
  fake_last_map_address = addr;
  return (void *)syscall(SYS_mmap, addr, len, prot, flags, fd, offset);
}
