/* SPDX-License-Identifier: MIT */

/* Debugging aid: counts the separate pieces of mapped memory.

   The console has no /proc to show a process its own mappings. This file
   keeps one byte for every 16 KiB page of the first 64 GiB of addresses
   and updates it from the wrappers in ps5-vmlock.c. (The console places
   a program at 0x200000000 and mappings without a hint in the 6.8 GiB
   after it; V8 asks for addresses of its own choice, and those were seen
   up to 0xffc57c000.) From that it counts the pieces
   the kernel has to keep track of:

   - "pieces": runs of pages with the same protection, where two
     mappings made by separate calls count as two even when they touch
   - "merged": the same, counting mappings that touch and have the same
     protection as one, which the kernel is free to do

   The kernel's real number is between the two. Only mappings made
   through the wrappers are seen; the console's own libraries and thread
   stacks are not.

   Linked only when PS5_VM_TRACK is set while linking with ps5-cc. With
   PS5_VM_TRACE set at run time, prints the counts when a mapping is
   refused and when the program exits. */

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { kPageShift = 14, kStartMark = 0x80, kSampleEvery = 256 };
#define TRACK_BASE ((uintptr_t)0)
#define TRACK_PAGES ((size_t)64 << (30 - kPageShift))

/* 0 for a page that is not mapped, else its protection plus one, with
   kStartMark on the first page of each mapping. Changed only under the
   lock of ps5-vmlock.c. */
static unsigned char track_pages[TRACK_PAGES];
static unsigned long track_ops;
/* Mappings the table does not cover, so that a wrong guess about where
   the console places memory shows in the report. */
static unsigned long track_outside;
static uintptr_t track_lowest = UINTPTR_MAX, track_highest;
static size_t track_peak_pieces, track_peak_merged, track_peak_mapped;

/* Not static: the test on the PC reads the counts through it. */
void ps5_vm_track_count(size_t *pieces, size_t *merged, size_t *mapped) {
  unsigned char previous = 0;

  *pieces = *merged = *mapped = 0;
  if (track_highest == 0) return;
  size_t from = (track_lowest - TRACK_BASE) >> kPageShift;
  size_t to = ((track_highest - TRACK_BASE) >> kPageShift) + 1;
  if (from > TRACK_PAGES) from = TRACK_PAGES;
  if (to > TRACK_PAGES) to = TRACK_PAGES;
  for (size_t i = from; i < to; i++) {
    unsigned char page = track_pages[i];
    unsigned char prot = page & ~kStartMark;

    if (prot != 0) {
      (*mapped)++;
      if (prot != previous) {
        (*pieces)++;
        (*merged)++;
      } else if (page & kStartMark) {
        (*pieces)++;
      }
    }
    previous = prot;
  }
}

static void track_sample(void) {
  size_t pieces, merged, mapped;

  ps5_vm_track_count(&pieces, &merged, &mapped);
  if (pieces > track_peak_pieces) track_peak_pieces = pieces;
  if (merged > track_peak_merged) track_peak_merged = merged;
  if (mapped > track_peak_mapped) track_peak_mapped = mapped;
}

/* `prot` below zero: the range was unmapped. `start` says the range is a
   mapping of its own, not a change inside one. Called under the lock. */
void ps5_vm_track(void *addr, size_t len, int prot, int start) {
  uintptr_t first = (uintptr_t)addr;

  if (len == 0) return;
  if (prot >= 0 && start) {
    if (first < track_lowest) track_lowest = first;
    if (first + len > track_highest) track_highest = first + len;
  }
  if (first - TRACK_BASE >= (TRACK_PAGES << kPageShift)) {
    if (prot >= 0 && start) track_outside++;
    return;
  }
  size_t begin = (first - TRACK_BASE) >> kPageShift;
  size_t count = (len + ((size_t)1 << kPageShift) - 1) >> kPageShift;
  if (count > TRACK_PAGES - begin) count = TRACK_PAGES - begin;

  if (prot < 0) {
    memset(track_pages + begin, 0, count);
    /* What is left after the hole is a piece of its own. */
    if (begin + count < TRACK_PAGES && track_pages[begin + count] != 0) {
      track_pages[begin + count] |= kStartMark;
    }
  } else {
    unsigned char value = (unsigned char)((prot & 7) + 1);

    if (start) {
      memset(track_pages + begin, value, count);
      track_pages[begin] |= kStartMark;
      if (begin + count < TRACK_PAGES && track_pages[begin + count] != 0) {
        track_pages[begin + count] |= kStartMark;
      }
    } else {
      /* A change of protection keeps the marks where mappings start. */
      for (size_t i = begin; i < begin + count; i++) {
        if (track_pages[i] != 0) {
          track_pages[i] = (track_pages[i] & kStartMark) | value;
        }
      }
    }
  }
  if (++track_ops % kSampleEvery == 0) track_sample();
}

/* Called under the lock, or at exit. */
void ps5_vm_track_report(const char *when) {
  size_t pieces, merged, mapped;

  ps5_vm_track_count(&pieces, &merged, &mapped);
  track_sample();
  fprintf(stderr,
          "ps5-vmtrack: %s: %zu pieces (%zu merged), %zu MiB; peaks %zu "
          "pieces (%zu merged), %zu MiB; mappings from %#lx to %#lx, %lu "
          "outside the table\n",
          when, pieces, merged, mapped >> (20 - kPageShift),
          track_peak_pieces, track_peak_merged,
          track_peak_mapped >> (20 - kPageShift),
          (unsigned long)track_lowest, (unsigned long)track_highest,
          track_outside);
}
