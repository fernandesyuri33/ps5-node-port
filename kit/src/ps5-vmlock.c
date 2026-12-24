/* SPDX-License-Identifier: MIT */

/* One lock around every call that changes the address space or goes
   through the SDK's kernel helpers, and a retry for executable memory.

   Why the lock: the SDK's mmap() and mprotect() do not ask the kernel for
   executable memory, because the kernel would refuse. When PROT_EXEC is
   requested they call kernel_mprotect(), which looks the mapping up in
   the kernel's own tree of the process's mappings and writes the
   protection byte of each entry directly. It reads and writes kernel
   memory through one pair of sockets and one pipe that the whole process
   shares, set up with several system calls per access and no lock.
   dlopen(), dlsym(), dlclose() and dladdr() read kernel memory the same
   way. Two threads inside those helpers at once can each move the
   other's target address, so a read returns the wrong data and a write
   lands on the wrong kernel address.

   Why the retry: the lookup walks the kernel's tree from user space, one
   read at a time, while the kernel reshapes that tree whenever any
   thread maps or unmaps memory. The lock keeps this program's own calls
   out of the way, but mappings made inside the console's libraries
   (their allocator, thread stacks) never pass through here. When one of
   those lands in the middle of a lookup, the lookup can miss an entry
   that exists, and the SDK reports EPERM. Seen with Node when several
   worker threads start together (probes/RESULTS.md in ps5-worker). The
   refusal is false, so asking again is correct; the request is the same
   and setting a protection twice changes nothing.

   How: ps5-cc links with --wrap for the functions below, so every call
   from the program and from the static libraries arrives here, takes the
   lock, and goes on to the real function. The lock is recursive because
   the SDK's mmap() calls munmap() when it fails.

   Set PS5_VM_TRACE in the environment to get one line on stderr for each
   retry and each of the first refused mappings and, when the program
   exits, the number of calls of each kind and the time spent in them, the
   time spent in the requests for executable memory, the time threads
   waited for the lock, and how much address space the program had mapped
   through here (the console gives a process about 6.8 GiB of it). The
   variable is read when a line would be printed, not at start: the first
   call can come before main() (from the allocator), and a launcher may
   only set the variable in main().

   The mmap wrapper also drops an address given without MAP_FIXED, unless
   PS5_VM_KEEP_HINTS is in the environment; the reason is at
   vm_keep_hints() below. */

#include <sys/types.h>
#include <sys/mman.h>

#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

void *__real_mmap(void *, size_t, int, int, int, off_t);
int __real_munmap(void *, size_t);
int __real_mprotect(void *, size_t, int);
int __real_madvise(void *, size_t, int);
void *__real_dlopen(const char *, int);
void *__real_dlsym(void *, const char *);
int __real_dlclose(void *);
int __real_dladdr(const void *, Dl_info *);

/* How many times a refused request for executable memory is repeated.
   The first few follow each other after a yield; the rest wait one
   millisecond each, so a request that keeps failing gives up after about
   a twentieth of a second. */
enum { kExecRetries = 50, kExecQuickRetries = 5 };

static pthread_once_t vm_once = PTHREAD_ONCE_INIT;
static pthread_mutex_t vm_mutex;
static int vm_ready;

enum { kMap, kUnmap, kProtect, kAdvise, kAdviseAllocator, kLibrary, kKinds };
static const char *const vm_kind_names[kKinds] = {
    "map", "unmap", "protect", "advise", "advise by the allocator", "library"};

/* Present when the program is linked with the kit's allocator; tells its
   memory from everyone else's, for the trace only. */
_Bool mi_is_in_heap_region(const void *) __attribute__((weak));

/* Only changed while holding the lock. */
static struct {
  struct {
    unsigned long calls;
    long long ns, longest_ns;
  } kind[kKinds];
  unsigned long exec_calls, retries, waits, refused;
  long long exec_ns, wait_ns, longest_exec_ns, longest_wait_ns;
  /* Bytes mapped and not yet unmapped. Mappings placed over existing ones
     (MAP_FIXED) are not added, so this follows the address space in use. */
  long long mapped, peak_mapped;
} vm_stats;

/* Present when the program is linked with ps5-vmtrack.c, a debugging aid
   that counts the separate pieces of mapped memory. */
void ps5_vm_track(void *addr, size_t len, int prot, int start)
    __attribute__((weak));
void ps5_vm_track_report(const char *when) __attribute__((weak));

/* How many refused mappings get a line of their own when tracing. */
enum { kRefusedLines = 20 };

/* Nanoseconds on a clock that only goes forward. */
static long long vm_now(void) {
  struct timespec ts;

  if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
  return ts.tv_sec * 1000000000LL + ts.tv_nsec;
}

static int vm_tracing(void) { return getenv("PS5_VM_TRACE") != NULL; }

static void vm_report(void) {
  if (!vm_tracing()) return;
  if (ps5_vm_track_report != NULL) ps5_vm_track_report("at exit");
  for (int i = 0; i < kKinds; i++) {
    fprintf(stderr, "ps5-vm: %s: %lu calls in %.1f ms (longest %.1f ms)\n",
            vm_kind_names[i], vm_stats.kind[i].calls,
            vm_stats.kind[i].ns / 1e6, vm_stats.kind[i].longest_ns / 1e6);
  }
  fprintf(stderr,
          "ps5-vm: executable requests: %lu in %.1f ms (longest %.1f ms), "
          "%lu retries\n"
          "ps5-vm: lock: waited %lu times, %.1f ms in all (longest %.1f ms)\n"
          "ps5-vm: mapped: %lld MiB at the end, %lld MiB at the peak, "
          "%lu mappings refused\n",
          vm_stats.exec_calls, vm_stats.exec_ns / 1e6,
          vm_stats.longest_exec_ns / 1e6, vm_stats.retries, vm_stats.waits,
          vm_stats.wait_ns / 1e6, vm_stats.longest_wait_ns / 1e6,
          vm_stats.mapped >> 20, vm_stats.peak_mapped >> 20, vm_stats.refused);
}

/* Registered here and not on the first call: that call can come from
   inside the allocator, where atexit() must not allocate. */
__attribute__((constructor)) static void vm_register_report(void) {
  atexit(vm_report);
}

static void vm_init(void) {
  pthread_mutexattr_t attr;

  if (pthread_mutexattr_init(&attr) != 0) return;
  if (pthread_mutexattr_settype(&attr, PTHREAD_MUTEX_RECURSIVE) == 0 &&
      pthread_mutex_init(&vm_mutex, &attr) == 0) {
    vm_ready = 1;
  }
  pthread_mutexattr_destroy(&attr);
}

/* Returns 1 when the lock was taken. If the lock could not be created
   the call goes ahead without it, as it did before this file existed. */
static int vm_lock(void) {
  pthread_once(&vm_once, vm_init);
  if (!vm_ready) return 0;

  /* A wait counts when the lock was not free at once. */
  if (pthread_mutex_trylock(&vm_mutex) == 0) return 1;
  long long start = vm_now();
  if (pthread_mutex_lock(&vm_mutex) != 0) return 0;
  long long waited = vm_now() - start;
  vm_stats.waits++;
  vm_stats.wait_ns += waited;
  if (waited > vm_stats.longest_wait_ns) vm_stats.longest_wait_ns = waited;
  return 1;
}

/* Adds one call of this kind that began at `start`; `prot` says whether
   it was a request for executable memory. */
static void vm_count(int kind, int prot, long long start) {
  long long took = vm_now() - start;

  vm_stats.kind[kind].calls++;
  vm_stats.kind[kind].ns += took;
  if (took > vm_stats.kind[kind].longest_ns) {
    vm_stats.kind[kind].longest_ns = took;
  }
  if (!(prot & PROT_EXEC)) return;
  vm_stats.exec_calls++;
  vm_stats.exec_ns += took;
  if (took > vm_stats.longest_exec_ns) vm_stats.longest_exec_ns = took;
}

/* Leaves errno as the wrapped call set it. */
static void vm_unlock(int locked) {
  int saved = errno;

  if (locked) pthread_mutex_unlock(&vm_mutex);
  errno = saved;
}

/* True when the SDK has just refused executable memory with the error it
   uses for "the kernel helper failed". `attempt` counts the repeats so
   far; this waits before the next one. */
static int vm_exec_retry(const char *what, void *addr, size_t len, int prot,
                         int attempt) {
  if (!(prot & PROT_EXEC) || errno != EPERM || attempt >= kExecRetries) {
    return 0;
  }
  vm_stats.retries++;
  if (vm_tracing()) {
    fprintf(stderr, "ps5-vm: %s %p %zu bytes prot %d refused, retry %d\n",
            what, addr, len, prot, attempt + 1);
  }
  if (attempt < kExecQuickRetries) {
    sched_yield();
  } else {
    usleep(1000);
  }
  return 1;
}

/* An address given to mmap without MAP_FIXED is only a wish, and by
   default this file drops it, so that the console places the mapping
   itself, next to the others.

   V8 asks for every 256 KiB page of its heap at a random address, which
   spreads thousands of small mappings over 64 GiB of addresses. The
   console charges such a mapping for much more than its size: a program
   with about 2500 to 3000 of them and only 2 to 3 GiB mapped had further
   mappings refused (errno 12), where a program with few mappings reaches
   6.5 GiB. Placed by the console, mappings touch each other and the same
   programs run with no refusal.

   PS5_VM_KEEP_HINTS in the environment keeps the addresses, to compare.
   It is read at the first mapping that has one, which in a program
   started by a launcher is after the launcher has set the environment.
   Called under the lock. */
static int vm_keep_hints(void) {
  static int keep = -1;

  if (keep < 0) keep = getenv("PS5_VM_KEEP_HINTS") != NULL;
  return keep;
}

void *__wrap_mmap(void *addr, size_t len, int prot, int flags, int fd,
                  off_t offset) {
  int locked = vm_lock();
  long long start = vm_now();

  if (addr != NULL && !(flags & MAP_FIXED) && !vm_keep_hints()) addr = NULL;
  void *result = __real_mmap(addr, len, prot, flags, fd, offset);

  for (int attempt = 0;
       result == MAP_FAILED && vm_exec_retry("map", addr, len, prot, attempt);
       attempt++) {
    result = __real_mmap(addr, len, prot, flags, fd, offset);
  }
  vm_count(kMap, prot, start);
  if (result == MAP_FAILED) {
    int saved = errno;

    if (vm_stats.refused++ < kRefusedLines && vm_tracing()) {
      fprintf(stderr,
              "ps5-vm: map %zu bytes at %p prot %d flags %#x refused, errno "
              "%d, with %lld MiB mapped\n",
              len, addr, prot, flags, saved, vm_stats.mapped >> 20);
      if (ps5_vm_track_report != NULL) ps5_vm_track_report("at the refusal");
    }
    errno = saved;
  } else {
    if (!(flags & MAP_FIXED)) {
      vm_stats.mapped += len;
      if (vm_stats.mapped > vm_stats.peak_mapped) {
        vm_stats.peak_mapped = vm_stats.mapped;
      }
    }
    if (ps5_vm_track != NULL) ps5_vm_track(result, len, prot, 1);
  }
  vm_unlock(locked);
  return result;
}

int __wrap_munmap(void *addr, size_t len) {
  int locked = vm_lock();
  long long start = vm_now();
  int result = __real_munmap(addr, len);

  vm_count(kUnmap, 0, start);
  if (result == 0) {
    vm_stats.mapped -= len;
    if (ps5_vm_track != NULL) ps5_vm_track(addr, len, -1, 0);
  }
  vm_unlock(locked);
  return result;
}

int __wrap_mprotect(void *addr, size_t len, int prot) {
  int locked = vm_lock();
  long long start = vm_now();
  int result = __real_mprotect(addr, len, prot);

  for (int attempt = 0;
       result != 0 && vm_exec_retry("protect", addr, len, prot, attempt);
       attempt++) {
    result = __real_mprotect(addr, len, prot);
  }
  vm_count(kProtect, prot, start);
  if (result == 0 && ps5_vm_track != NULL) ps5_vm_track(addr, len, prot, 0);
  vm_unlock(locked);
  return result;
}

int __wrap_madvise(void *addr, size_t len, int advice) {
  int locked = vm_lock();
  long long start = vm_now();
  int result = __real_madvise(addr, len, advice);

  vm_count(mi_is_in_heap_region != NULL && mi_is_in_heap_region(addr)
               ? kAdviseAllocator
               : kAdvise,
           0, start);
  vm_unlock(locked);
  return result;
}

void *__wrap_dlopen(const char *path, int mode) {
  int locked = vm_lock();
  long long start = vm_now();
  void *result = __real_dlopen(path, mode);

  vm_count(kLibrary, 0, start);
  vm_unlock(locked);
  return result;
}

void *__wrap_dlsym(void *handle, const char *name) {
  int locked = vm_lock();
  long long start = vm_now();
  void *result = __real_dlsym(handle, name);

  vm_count(kLibrary, 0, start);
  vm_unlock(locked);
  return result;
}

int __wrap_dlclose(void *handle) {
  int locked = vm_lock();
  long long start = vm_now();
  int result = __real_dlclose(handle);

  vm_count(kLibrary, 0, start);
  vm_unlock(locked);
  return result;
}

int __wrap_dladdr(const void *addr, Dl_info *info) {
  int locked = vm_lock();
  long long start = vm_now();
  int result = __real_dladdr(addr, info);

  vm_count(kLibrary, 0, start);
  vm_unlock(locked);
  return result;
}
