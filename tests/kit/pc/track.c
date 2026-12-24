/* SPDX-License-Identifier: MIT */

/* PC test of the counting in kit/src/ps5-vmtrack.c. It calls the counter
   directly with made-up addresses; nothing is mapped. */

#include <stddef.h>
#include <stdio.h>

void ps5_vm_track(void *addr, size_t len, int prot, int start);
void ps5_vm_track_count(size_t *pieces, size_t *merged, size_t *mapped);

#define BASE ((char *)0x200000000)
enum { kPage = 16384 };

static int failed;

static void expect(const char *what, size_t pieces, size_t merged,
                   size_t pages) {
  size_t got_pieces, got_merged, got_pages;

  ps5_vm_track_count(&got_pieces, &got_merged, &got_pages);
  int ok = got_pieces == pieces && got_merged == merged && got_pages == pages;
  printf("%s %s: %zu pieces, %zu merged, %zu pages\n", ok ? "ok  " : "FAIL",
         what, got_pieces, got_merged, got_pages);
  if (!ok) failed++;
}

int main(void) {
  expect("nothing mapped yet", 0, 0, 0);
  ps5_vm_track(BASE, 10 * kPage, 3, 1);
  expect("one mapping", 1, 1, 10);
  ps5_vm_track(BASE + 10 * kPage, 10 * kPage, 3, 1);
  expect("a neighbour that touches it", 2, 1, 20);
  ps5_vm_track(BASE + 4 * kPage, 2 * kPage, 0, 1);
  expect("a mapping without access placed inside", 4, 3, 20);
  ps5_vm_track(BASE + 4 * kPage, 2 * kPage, 3, 0);
  expect("its protection changed back", 4, 1, 20);
  ps5_vm_track(BASE + 12 * kPage, 2 * kPage, -1, 0);
  expect("a hole punched", 5, 2, 18);
  ps5_vm_track(BASE, 20 * kPage, -1, 0);
  expect("everything unmapped", 0, 0, 0);
  ps5_vm_track((void *)0xffc000000, 64 * kPage, 3, 1);
  expect("a high address", 1, 1, 64);
  ps5_vm_track((void *)0x7f0000000000, kPage, 3, 1);
  expect("an address above the table is not counted", 1, 1, 64);
  ps5_vm_track((char *)((size_t)64 << 30) - kPage, 4 * kPage, 3, 1);
  expect("a mapping across the end of the table", 2, 2, 65);
  printf("%d checks failed\n", failed);
  return failed != 0;
}
