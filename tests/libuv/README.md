# libuv's own tests on the console

libuv's test runner starts each test as a child process of itself with
`fork` and `execvp`, and a payload cannot do the second. `ps5_run_test.c`
replaces the runner: it runs one test in its own process, taking the
test's name from a file, because an ELF job takes no arguments.
`drive.py` sends the name and the program to the console once per test
through [ps5-worker](https://github.com/fernandesyuri33/ps5-worker) and
checks between tests that the console still answers.

- `tests-run.txt`: the 335 tests that were run. Left out on purpose:
  tests that start processes, send signals, or change priority,
  affinity or resource limits, and libuv's helper and benchmark entries.
- `results.tsv`: the verdict per test from the run of 2026-12-24 on
  firmware 14.10: 298 pass, 5 not applicable, 32 fail.

The test program is libuv's test objects (all but `run-tests.c`) linked
with `ps5_run_test.c`, the patched `libuv.a` and the kit's replacement
stubs first on the link line.

## Why the 32 fail

| Cause | Tests |
| --- | --- |
| No Unix socket on a path | `pipe_bind_error_addrinuse`, `pipe_bind_error_inval`, `pipe_connect_close_multiple`, `pipe_connect_multiple`, `pipe_getsockname`, `pipe_pending_instances`, `pipe_server_close`, `pipe_set_chmod`, `handle_fileno`, `udp_send_unix` |
| No symbolic or hard links on `/data` | `fs_symlink`, `fs_link`, `fs_chown`, `fs_file_loop`, `fs_fstat_st_dev`, `fs_lutime` |
| `/data` does not keep the access time | `fs_utime`, `fs_futime`, `fs_utime_round` |
| No user database | `get_passwd`, `get_passwd2`, `get_group`, `homedir`, `platform_output` |
| Empty host name | `gethostname` |
| `SO_REUSEPORT` refused | `tcp_reuseport`, `udp_reuseport` |
| Other, not looked into further | `getnameinfo_basic_ip6`, `watcher_cross_stop`, `fs_statfs`, `dlerror`, `fs_realpath` |
