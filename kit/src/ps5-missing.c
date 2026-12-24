/* SPDX-License-Identifier: MIT */

/* Functions that the SDK's headers declare but none of its libraries
   provide. Programs written for FreeBSD link against them, so the port
   gives each a definition that says "nothing here". They go in
   libps5port.a, which ps5-cc adds at the end of every link; the linker
   takes a member from it only when the function is otherwise missing. */

#include <sys/types.h>
#include <sys/link_elf.h>

#include <errno.h>
#include <unistd.h>

/* Walks the loaded ELF objects. Reports none: the callback is not called. */
int dl_iterate_phdr(__dl_iterate_hdr_callback callback, void *data) {
  (void)callback;
  (void)data;
  return 0;
}

/* Sets the group list from the user database. The console has no user
   database to read. */
int initgroups(const char *name, gid_t basegid) {
  (void)name;
  (void)basegid;
  errno = ENOSYS;
  return -1;
}
