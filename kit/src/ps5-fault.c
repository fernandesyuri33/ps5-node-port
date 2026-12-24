/* SPDX-License-Identifier: MIT */

/* A debugging aid, linked only when PS5_FAULT_REPORT=1 is in the
   environment of the link (see bin/ps5-cc). The console gives no core
   file and no debugger, and a program that faults just ends with exit
   code 137. With this object in the program, a fault prints the signal,
   the address it touched, the registers, and every value on the stack
   that points into the program, each as an offset from the start of the
   program image. Look an offset up with: llvm-nm -n program | sort.

   The console's kernel hands the handler the registers 0x30 bytes further
   in than the SDK's ucontext_t says (measured: the fault address showed up
   where the header puts the stack pointer). */

#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <ucontext.h>
#include <unistd.h>

extern void _start(void);
extern char __init_array_start[];

enum { kConsoleShift = 6, kStackWords = 512 };

static void fault_report(int sig, siginfo_t *info, void *raw) {
  static const char *const names[] = {
      "rdi", "rsi", "rdx", "rcx", "r8",  "r9",  "rax", "rbx",
      "rbp", "r10", "r11", "r12", "r13", "r14", "r15"};
  ucontext_t *context = raw;
  unsigned long *regs = (unsigned long *)&context->uc_mcontext + kConsoleShift;
  unsigned long base = (unsigned long)&_start;
  unsigned long limit = (unsigned long)__init_array_start;
  unsigned long rip = regs[20];
  unsigned long rsp = regs[23];
  char line[160];
  int n = snprintf(line, sizeof line,
                   "ps5-fault: signal %d touching %p, image at %lx, rip %lx "
                   "(offset %lx), rsp %lx\n",
                   sig, info ? info->si_addr : NULL, base, rip, rip - base, rsp);
  write(2, line, n);
  for (int i = 0; i < 15; i++) {
    unsigned long value = regs[i + 1];
    if (value >= base && value < limit)
      n = snprintf(line, sizeof line, "ps5-fault:   %s %lx (offset %lx)\n",
                   names[i], value, value - base);
    else
      n = snprintf(line, sizeof line, "ps5-fault:   %s %lx\n", names[i], value);
    write(2, line, n);
  }
  if (rsp > 0x10000 && (rsp & 7) == 0) {
    unsigned long *stack = (unsigned long *)rsp;
    for (int i = 0; i < kStackWords; i++) {
      if (stack[i] < base || stack[i] >= limit) continue;
      n = snprintf(line, sizeof line, "ps5-fault:   stack[%d] offset %lx\n", i,
                   stack[i] - base);
      write(2, line, n);
    }
  }
  _exit(128 + sig);
}

__attribute__((constructor)) static void fault_init(void) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = fault_report;
  action.sa_flags = SA_SIGINFO;
  sigaction(SIGSEGV, &action, NULL);
  sigaction(SIGBUS, &action, NULL);
  sigaction(SIGILL, &action, NULL);
  sigaction(SIGFPE, &action, NULL);
  sigaction(SIGABRT, &action, NULL);
}
