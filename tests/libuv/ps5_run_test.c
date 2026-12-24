/* Runs one test of libuv's own suite, in this process, on the console.
 *
 * libuv's runner starts every test as a child process of itself with
 * fork and execvp, and a payload cannot do the second. An ELF job takes no
 * arguments either, so the name of the test comes from a file. "--list" in
 * that file prints the table of tests instead.
 */
#include <sys/stat.h>

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "uv.h"
#include "runner.h"
#include "task.h"

#include "test-list.h"

#define NAME_FILE "/data/ps5-worker/uvtest.name"
#define WORK_DIR "/data/ps5-worker/uvtest"

/* Only the terminal tests use it, and there is no terminal. */
int openpty(int* amaster, int* aslave, char* name, void* termp, void* winp) {
  (void) amaster;
  (void) aslave;
  (void) name;
  (void) termp;
  (void) winp;
  errno = ENOSYS;
  return -1;
}

int main(void) {
  static char* fake_argv[] = {"uv_run_tests", NULL};
  char name[128];
  task_entry_t* task;
  size_t n;
  FILE* f;
  int r;

  f = fopen(NAME_FILE, "r");
  if (f == NULL) {
    printf("cannot open %s: %s\n", NAME_FILE, strerror(errno));
    return 2;
  }
  n = fread(name, 1, sizeof(name) - 1, f);
  fclose(f);
  name[n] = '\0';
  name[strcspn(name, " \t\r\n")] = '\0';

  platform_init(1, fake_argv);

  if (strcmp(name, "--list") == 0) {
    for (task = TASKS; task->main; task++)
      printf("%s %s %d\n", task->task_name, task->process_name, task->is_helper);
    return 0;
  }

  if (mkdir(WORK_DIR, 0755) && errno != EEXIST) {
    printf("cannot create %s: %s\n", WORK_DIR, strerror(errno));
    return 2;
  }
  if (chdir(WORK_DIR)) {
    printf("cannot enter %s: %s\n", WORK_DIR, strerror(errno));
    return 2;
  }

  printf("test %s\n", name);
  r = run_test_part(name, name);
  printf("result %d\n", r);
  return r;
}
