# ps5-vitest and ps5-tsc

`ps5-vitest` is one command that runs a TypeScript project's [vitest](https://vitest.dev) tests on a PlayStation 5 instead of on your PC.

```
$ ps5-vitest
[ps5-vitest] files: 418 needed, 1 sent, 0 removed (0.3 s)

 RUN  v4.1.0 /home/me/my-project

 ✓ test/math.test.ts (6 tests) 19ms
 ✓ test/text.test.ts (3 tests) 9ms

 Test Files  2 passed (2)
      Tests  9 passed (9)

[ps5-vitest] the console: test files 2 passed, 0 failed, 0 skipped; tests 9 passed, 0 failed (run 2.7 s, whole command 3.1 s)
[ps5-vitest] results: /home/me/.cache/ps5-vitest/my-project/results.json
```

It sends the console only the files that changed since the last run, starts vitest there with the Node port of this repository, shows the output as it comes, with your PC's paths in it, and brings vitest's JSON results back. The exit code says what happened, so a script or a coding agent can use it in place of `vitest run`.

`ps5-tsc` does the same for type checking (`tsc --noEmit`); see [Type Checking](#type-checking-ps5-tsc).

## What You Need

- A PlayStation 5 that already runs unsigned code, with the [ps5-worker](https://github.com/fernandesyuri33/ps5-worker) daemon (0.8.0 or later) running on it.
- The Node binary of this repository on the console, at `/data/ps5-node/node` (see the [repository README](../README.md) for how it is built and sent).
- On the PC: Linux or macOS, Node 20 or later, `npm`, `python3`, and a checkout of ps5-worker. The variable `PS5_WORKER` names that checkout; its client finds the console's address in `PS5_HOST` or in the checkout's `.env`.
- A project that uses vitest with vite 8 or later. Older vite bundles with native programs (esbuild, rollup) that the console cannot load; vite 8 uses rolldown, which has a WebAssembly build.

- For `ps5-tsc`, and optionally for faster test runs: ps5-worker's application open on the console (see [The Application](#the-application)).

The tools have no npm dependencies of their own.

## Start

From a checkout of this repository:

```
export PS5_WORKER=~/src/ps5-worker
cd ~/src/my-project
node ~/src/ps5-node-port/cli/bin/ps5-vitest.mjs init      # writes ps5-vitest.config.json
node ~/src/ps5-node-port/cli/bin/ps5-vitest.mjs doctor    # checks the PC, the project and the console
node ~/src/ps5-node-port/cli/bin/ps5-vitest.mjs           # runs the tests on the console
```

Or add it to the project, so that `npx ps5-vitest` and a `package.json` script work:

```
npm install --save-dev /path/to/ps5-node-port
```

`init` writes the smallest configuration that can work:

```json
{
  "name": "my-project",
  "files": ["src", "test", "package.json", "tsconfig.json", "vitest.config.ts"]
}
```

`files` has to list everything the tests read: sources, tests, fixtures, `tsconfig` files (the bundler reads them), the vitest config. Nothing else of the project goes to the console.

## Commands

| Command | What it does |
| --- | --- |
| `ps5-vitest [run] [options] [vitest arguments]` | Sends what changed, runs the tests, brings the results back |
| `ps5-vitest sync` | Only brings the console up to date |
| `ps5-vitest doctor` | Checks the PC, the project and the console, and says what is missing |
| `ps5-vitest init` | Writes a starting `ps5-vitest.config.json` in the current directory |
| `ps5-vitest pause [reason]` | Keeps every run on this PC off the console until `resume`; runs end at once with exit code 3 |
| `ps5-vitest resume` | Lets runs use the console again |

| Option | Meaning |
| --- | --- |
| `-c, --config <file>` | The configuration to use. Default: the nearest `ps5-vitest.config.json` going up from the current directory |
| `--threads <n>` | Test threads on the console. Default: `threads` of the configuration, or 4; in the application `console.appThreads`, or 8 |
| `--timeout <seconds>` | Limit for the test run. Default: `timeoutSeconds`, or 900 |
| `--summary` | Print only the result and what failed, in a few lines; the whole output goes to a file (see below) |
| `--json <file>` | Where to write vitest's JSON results, with the PC's paths. Default: a file in the cache directory, named at the end of the run |
| `--local` | Run in a directory of this PC instead of the console, with the same files and settings. Tells a failure of the console from a failure of the setup |
| `--no-sync` | Run with what the console already has |
| `--dry-run` | Show how many files would be sent and which packages; change nothing |
| `--wait <seconds>` | How long to wait for another `ps5-vitest` run on this PC to finish. Default: 1800 |
| `--if-fast` | Measure the console's memory first (under a second) and give up with exit code 3 when it is in its slow state (see Limits). For runs too long to be worth it there |
| `--verbose` | With `--dry-run`: name the files |

The command, when given, comes first, before the options. Anything else goes to vitest as it is: `ps5-vitest src/orders`, `ps5-vitest -t "rounds half up"`, `ps5-vitest --testTimeout=20000 --bail=1`. A path of the PC in an argument is turned into the path on the console.

| Exit code | Meaning |
| --- | --- |
| 0 | All tests passed |
| 1 | Tests failed |
| 2 | Wrong usage or configuration |
| 3 | The console is unavailable: off, no daemon, no Node binary, `PS5_WORKER` not set, paused with `ps5-vitest pause`, busy with another run for longer than `--wait`, or slow with `--if-fast` |
| 4 | The run itself failed (also when vitest ended with 1 and left no results), hit its time limit, or stopped making progress twice |

A caller that wants to fall back to the PC does it on 3: `ps5-vitest "$@"; [ $? -eq 3 ] && vitest run "$@"`. Or the tool does it: see `pc.whenAway` below.

### A Short Answer

The output of a large suite is a line or more per test file, and a coding agent that calls the tool pays for reading each one. With `--summary` the tool prints this instead:

```
FAILED: test files 917 passed, 1 failed, 96 skipped; tests 9469 passed, 1 failed (289 s)

Failed (1 file):
  src/orders/total.test.ts
    order total rounds half up:12
      AssertionError: expected 10 to be 11 // Object.is equality

Failed only on the console, passed on this PC (1 file):
  test/build-script.test.ts (12 tests)

Full output: /home/me/.cache/ps5-vitest/my-project/output/20261225-190000-4711.log
Results: /home/me/.cache/ps5-vitest/my-project/results.json
```

It is made from vitest's JSON results by fixed rules: each failed test with its line and the first line of its error, up to 20 files and 30 tests, and the number of the ones left out. "Failed only on the console" needs `pc.retryFailed` (see below). An error outside any test, a run that was started again and a run that did not finish are said too, the last one with the end of the output. The last 10 outputs of a project are kept. Exit codes are the same, and messages about wrong usage or an unavailable console still go to standard error.

## Configuration

`ps5-vitest.config.json` takes comments and trailing commas.

| Setting | Meaning |
| --- | --- |
| `name` | Names the directory on the console (`/data/ps5-node/work/<name>`) and the cache directory on the PC. Letters, digits, `.`, `_`, `-`. Two projects must not share a name |
| `root` | The project's root, relative to this file. Default: the directory of this file. Lets the configuration live outside the project |
| `files` | Files and directories to send, relative to `root` |
| `exclude` | Patterns left out of `files`: `**` crosses directories, `*` does not, a pattern without `/` matches at any depth |
| `defaultExclude` | `false` turns off the built-in list: `node_modules`, `.git`, `dist`, `coverage`, `tmp`, `.nx`, `.vite`, `.turbo`, `.cache`, `.DS_Store` |
| `vitest.root` | The directory vitest runs in, relative to `root`. Default: `.` |
| `vitest.config` | A vitest config of the project to use as it is. Default: `vitest.config.*` in `vitest.root`, when none of the next three settings is given |
| `vitest.aliasesFrom` | A `tsconfig` file whose `compilerOptions.paths` become aliases |
| `vitest.aliases` | More aliases: `{ "@scope/lib": "libs/lib/src/index.ts" }`, targets relative to `root` |
| `vitest.test` | vitest's `test` settings for the generated config: `include`, `exclude` (added to vitest's defaults), `globals`, `environment`, `setupFiles`, `env` |
| `vitest.args` | vitest arguments added to every run, for instance `["--testTimeout=20000"]` |
| `dependencies.add` | Packages to send that the scan does not find |
| `dependencies.skip` | Packages not to send |
| `dependencies.keepTypes` | `true` also sends type declarations, source maps and READMEs of the packages. Default: left out |
| `threads` | Test threads on the console, for runs through the daemon. Default: 4. More than 5 did not help in what was measured |
| `timeoutSeconds` | Limit for the test run. Default: 900 |
| `stallSeconds` | How long a run may go on without any progress before it is ended and started again, once (see How It Works). Default: 60. `0` turns this off |
| `env` | Environment variables for the run on the console |
| `pc.files` | Patterns, relative to `root`, of test files that run on the PC (see below) |
| `pc.retryFailed` | `true` runs a test file that failed on the console again on the PC, whose answer counts. Default: `false` |
| `pc.command` | The program and its first arguments, up to vitest, for the files on the PC; started in `vitest.root`. Default: the project's vitest with this Node |
| `pc.threads` | Test workers on the PC, for `pc.files` and second tries. Default: 2 |
| `pc.whenAway` | `true`: when the console is unavailable, the whole run happens on the PC instead of ending with exit code 3, and so does a run that broke on the console and left no results (see below) |
| `fastMemoryNs` | The limit `--if-fast` uses, in nanoseconds per memory read. Default: 400 (measured: about 160 fast, 580 slow) |
| `console.node`, `console.workDir` | Where the Node binary and the work directories are on the console. Defaults: `/data/ps5-node/node`, `/data/ps5-node/work` |
| `console.appThreads` | Test threads when the run goes to the application. Default: 8 |

### Two Ways To Give vitest Its Config

**The project's own config.** With nothing under `vitest` in the configuration, the project's `vitest.config.*` is used as it is. This is the simple case, and it works when the config and its plugins are plain JavaScript.

**A generated config.** When the project's config cannot load on the console, the tool writes one. This is the case of a monorepo whose config uses a plugin with a native part (Nx's, for instance) to turn the `paths` of a `tsconfig` into aliases. Give `vitest.aliasesFrom`, `vitest.aliases` or `vitest.test`, and the generated config carries the aliases written out and the `test` settings, and no plugin:

```jsonc
{
  "name": "app-unit",
  "root": "../..",                                   // the monorepo's root
  "files": ["apps/app", "libs/lib-a", "libs/lib-b", "tsconfig.base.json"],
  "vitest": {
    "root": "apps/app",
    "aliasesFrom": "tsconfig.base.json",             // "@scope/lib-a" -> libs/lib-a/src/index.ts
    "test": {
      "globals": true,
      "environment": "node",
      "include": ["{src,tests}/**/*.{test,spec}.{ts,tsx}"],
      "exclude": ["**/*.integration.test.ts"]
    }
  },
  "threads": 5
}
```

Packages of the workspace that the project reaches through links in `node_modules` need this too: the console's disk has no symbolic links, so their folders go in `files` and each gets an alias. The tool names the ones it finds.

### Files That Stay on the PC

A large suite has a few files the console cannot run: one starts a program, one needs a database on `localhost`, one lints the whole repository. With `pc`, one command still runs the whole suite and gives one answer:

```jsonc
"pc": {
  "files": ["test/build-script.test.ts", "test/db/**"],
  "retryFailed": true
}
```

- **`files`** are left out of the run on the console and run on the PC at the same time, in the project itself, with the project's own vitest config. File filters on the command line apply to them too.
- **`retryFailed`** is for the ones nobody listed yet. A file that fails on the console runs again on the PC, and the PC's answer counts; the tool names the files that failed only on the console, so they can go in `files`. A real failure fails twice. It is off when `--bail` is given, because a run that stopped half-way says nothing of the rest, and when more than 50 files fail. An error outside any test, which vitest reports without naming a failed file, still fails the run.
- **`command`** is for a project that starts vitest through something else, for instance to load a `.env`: `["node", "--env-file=.env", "node_modules/vitest/vitest.mjs"]`.

The exit code is 0 only when every file passed, on one side or the other. The JSON results hold both.

### When the Console Is Off

A console is not always on. With `"pc": { "whenAway": true }` the caller does not have to care: whatever would end with exit code 3 (off, paused, busy for too long, slow with `--if-fast`, turned off in the middle of a run) runs on the PC instead, all of it, and the exit code, the summary and the JSON results are those of that run. The output says that it ran on the PC, and why.

The same goes for a run that broke on the console and left no results: vitest did not start or ended half-way, the files could not be put in place, or it stopped making progress twice. The output and the summary then say `the run broke on the console`: the answer is good, but the cause is worth a look.

That run happens in the project itself, started by `pc.command`, with the filters and options of the command line, the patterns of `vitest.test.exclude` left out, and as many test workers as the project's own vitest config sets. When `pc.command` first waits in a queue of the project, `--wait` is added to the time limit for it. Exit code 4 is left for a run that hit its time limit, or that broke after it had results or on the PC too. `sync` and `--dry-run` never fall back.

Trying costs next to nothing, so nothing is remembered and nobody has to say that the console is back: a console in rest mode refuses the connection at once, and one that does not answer at all is given up after 2.5 s.

A console that was restarted has lost the daemon. When its ELF loader is open (port 9021, or `PS5_PORT`), both tools send `daemon/daemon.elf` of the ps5-worker checkout and go on, as ps5-worker's MCP server does. `PS5_AUTO_DEPLOY=0` turns that off. Unlocking the console and opening the application stay with its owner.

## The Application

A payload started by the daemon gets part of the console: about 1.3 GB of real memory while an application is open, and a memory speed that depends on whether one is. ps5-worker also has an application of its own, "PS5 Worker", which runs the same Node with an application's share of the console. Its source, and how to build and install it, are in [`app/`](https://github.com/fernandesyuri33/ps5-worker/tree/main/app) of that repository.

`ps5-vitest` looks for it at the start of a run and uses it when it is open, with `console.appThreads` test threads; the output says so. Otherwise the run goes through the daemon as before. Files are always sent through the daemon.

- The application has to be opened with the controller. It can stay behind the home screen: the measured times are within 7% of the ones taken before that.
- It runs one job, then starts itself again, in about 2 seconds. The tools wait for that.
- It answers on port 9079 of the console, without a password, like the daemon: only for a network you trust.
- `PS5_APP=0` keeps a run out of it. `PS5_APP_PORT` names another port.

## Type Checking: `ps5-tsc`

```
export PS5_WORKER=~/src/ps5-worker
cd ~/src/my-project
node ~/src/ps5-node-port/cli/bin/ps5-tsc.mjs -p tsconfig.json
node ~/src/ps5-node-port/cli/bin/ps5-tsc.mjs -p apps/app/tsconfig.json -p libs/lib-a/tsconfig.json
node ~/src/ps5-node-port/cli/bin/ps5-tsc.mjs -c types.json
```

Each project gets what `tsc --noEmit -p <tsconfig>` does, with the project's own TypeScript, and the messages are the same. Several projects run at once. It needs the application open: one check of a large project takes more memory than a payload has.

A list for `-c`, which can live outside the project:

```json
{ "root": "../my-project", "projects": ["apps/app/tsconfig.json", "libs/lib-a/tsconfig.json"] }
```

`args` (more `tsc` options for every project), `threads` and `pc` are optional in it. `pc` says what happens when the console is unavailable:

```json
"pc": { "whenAway": true, "command": ["npm", "run", "typecheck"], "threads": 3 }
```

With `whenAway` the check runs on the PC instead of ending with exit code 3, and also when the run broke on the console before every project had its answer. `command`, started in `root`, is the project's own way to check the whole list, which may keep a cache; its exit code 0 is a pass and any other is a failure. Without it, for a part of the list (`-p`), and with extra `tsc` options, the tool checks the projects itself as `--local` does, `threads` at a time (default: 3).

| Option | Meaning |
| --- | --- |
| `-p, --project <path>` | A `tsconfig` file, or a folder with a `tsconfig.json`. Can be repeated |
| `-c, --config <file>` | A list of projects, as above |
| `--threads <n>` | Projects checked at the same time. Default: 6 |
| `--timeout <seconds>` | Limit for the whole run. Default: 600 |
| `--wait <seconds>` | How long to wait for another run of either tool on this PC. Default: 1800 |
| `--local` | Run on this PC, with the same files |
| `-- <options>` | More `tsc` options |

| Exit code | Meaning |
| --- | --- |
| 0 | No errors |
| 1 | Type errors |
| 2 | Wrong usage |
| 3 | The console is unavailable: off, paused, or the application is not open |
| 4 | The run itself failed or hit its time limit |

The whole repository around the projects goes along (the outermost folder with a `.git` or a `pnpm-workspace.yaml`): its TypeScript and JavaScript files, tracked or new, its `package.json` and `tsconfig` files, the other JSON files that a source imports, and the type declarations of the packages they use. They travel as two archives, one for the project and one for the packages, and an archive that did not change is not sent again. The longest checks of the last run start first. `ps5-vitest pause` stops it too, and the two tools never use the console at the same time.

**Limits:** no `tsc -b` and nothing is written, so a project that reads the built output of another does not find it: files in folders that git ignores and that hold builds and caches (`dist`, `coverage`, `.nx`, `.cache`, `tmp`) do not go along; the project has to be in a git repository; TypeScript 7 is a native program and is refused.

## How It Works

**Packages.** The console cannot run `npm`, and a `node_modules` made by pnpm is all symbolic links. So the tool builds its own, on the PC, in `~/.cache/ps5-vitest/<name>/deps`:

1. It reads the files in `files` for the packages they import, and takes the `dependencies` of every `package.json` among them. Type-only imports are skipped. Each package gets the version the project has installed.
2. It installs those with `npm`, flat, together with vitest, vite and rolldown at the project's versions.
3. It swaps rolldown's native part for its WebAssembly build, removes every other native part and says which packages lost one, and lets `PS5_WASM_MAX_PAGES` lower the bundler's memory ceiling (stock: 4 GiB reserved at once, more than the console gives).
4. It runs a one-line TypeScript test with the result on the PC. If that fails, it stops there.

This is repeated only when the list of packages or a version changes. Type declarations, source maps and READMEs are left out of what is sent: they are about half of the files, nothing reads them in a test run, and creating a file on the console's disk takes 7 to 9 ms.

**Files.** The tool keeps a record of what it sent (`.ps5-vitest/state.json` on the console: path and hash of each file) and compares it with the project on every run. A few changed files go one upload each. Many go as one `.tar.gz`, unpacked on the console by a script that also removes the files that are gone from the project. It removes only files it sent itself, so what the tests write on the console stays.

**The run.** vitest is started on the console with `--pool=threads` (the console starts no child processes), one thread for the bundler, and a preload that gives `os.tmpdir()` a directory that exists (the console has no `/tmp`, and Node there ignores `TMPDIR`) and `os.homedir()` an empty one (it has no home directory, and libraries that look for their settings there would fail). The output is passed on with the console's paths replaced by the PC's; the console's address is never printed.

**Two users.** On the console, programs of the daemon and ps5-worker's application are two different users, and neither can open the other's private directories (`mkdtemp` makes those) or write over its files. So each has a directory of its own for `os.tmpdir()`, `.ps5-vitest/tmp-daemon` and `.ps5-vitest/tmp`, emptied at the start of a run; something in it that cannot be removed is named in the output and does not stop the run. The unpacker removes a file it may not write over, and creates it again.

**A run that stops.** Once in a while a run on the console stops half-way and never ends; the cause is not known yet. So the process there reports every five seconds, from a thread of its own, how many tests and files have started or ended, whether the main thread answers, how much processor time was used, which test files are not finished and which modules vite still owes. The tool takes those lines out of the output. When nothing has moved for `stallSeconds`, or for 15 seconds longer than the longest time limit of a test in the run, it ends the run, prints what it knows, and starts it again once. The files on the PC go on meanwhile. If the second try stops too, the exit code is 4, or with `pc.whenAway` the run goes on on the PC. `--timeout` applies to each try. Each stop is also added to `stalls.jsonl` in the cache directory.

**One run at a time.** A lock file in the cache directory makes a second `ps5-vitest` on the same PC wait for the first. Two test runs on the console at once make both slow.

**A pause for the console's owner.** The console is also somebody's console. `ps5-vitest pause` writes a file in the cache directory, and until `ps5-vitest resume` removes it, every run on this PC ends with exit code 3 before the console is asked anything. Scripts and agents that fall back to the PC on 3 need no change. `--local` runs are not affected.

## What Was Measured

On one console (firmware 14.10, ps5-worker 0.8.0, Node 24.11.1 of this repository), on 2026-12-25, with another homebrew application open behind the home screen, which is the console's fast state (see Limits). CPU at 51 to 52 °C throughout. Each figure is one run.

**A small project** ([`tests/vitest`](../tests/vitest): 9 test files, 51 tests; vitest 4.1.0, vite 8.4.6, rolldown 1.6.0; 418 files with its packages):

| Run | Files sent | Whole command |
| --- | --- | --- |
| First | 418, as one archive, in 6.0 s | 8.8 s |
| Nothing changed | 0 | 2.8 to 2.9 s |
| After an edit, in a copy of the project | 2, one upload each, in 0.4 s | 3.7 s |

**The unit tests of an application of a private pnpm + Nx monorepo** (1,004 test files, 9,501 tests; generated config with the aliases of the monorepo's `tsconfig`; 5 threads; 11,341 files with its packages, a 28.9 MiB archive):

| Run | Where | Files sent | vitest's time | Whole command | Test files passed |
| --- | --- | --- | --- | --- | --- |
| First | Console | 11,341 in 103 s | 231 s | 337 s | 894 of 909 |
| Same files and settings, `--local` | PC | (copied) | 92 s | 98 s | 899 of 909 |
| One folder (2 test files), nothing changed | Console | 0 | 1.0 s | 3.0 s | 2 of 2 |

95 of the 1,004 files skip themselves without a database, in both places. The 10 files that fail on the PC fail on the console too. The 5 that fail only on the console: three start a `node` child process, one reaches a database on `localhost` that exists only on the PC, one rewrites a file several hundred times inside a 5 s limit. The pass counts on the console are the ones the same suite gave when it was copied and started by hand ([`tests/app`](../tests/app/README.md)).

**The same suite with `pc`**, as one command that gives the answer of the whole suite: 994 files on the console with 5 threads, 10 on the PC with 2 workers, compared with all 1,004 on the PC with the project's own config and 6 workers. Fast state, CPU at 53 to 54 °C. Each figure is one run.

| Run | Test files passed, skipped | Tests passed | Whole command | Processor time on the PC |
| --- | --- | --- | --- | --- |
| Console and PC | 909, 95 | 9,228 | 227 s | 44 s |
| PC only | 909, 95 | 9,228 | 145 s, including a wait of up to 21 s for the other run's PC part | 926 s |

The 10 files on the PC took 21 s, while the console was still running. Seven of them start a program, one needs the linter's setup of the whole repository, one a database, one a faster disk; the other failures of the table above went away when the files they read were listed in `files` and a variable was set.

Also checked: exit code 3 when the console is off (0.2 s when it refuses the connection, 2.6 s when nothing answers) and when `PS5_WORKER` is not set; a second run started while the first was on the console waited for it and then ran.

The watch for runs that stop was tried on the console with a test that blocks its thread for good on the first try: ended after 25 s without progress (the test was allowed 25 s, `stallSeconds` was 12), started again, finished in 3.0 s, 36 s for the whole command. The longest time without progress in a normal run of 303 test files was 3.2 s.

**In the application** (same day, behind the home screen, CPU at 58 to 60 °C; the suite had grown to 1,014 files by then). Each figure is one run.

| Run | Result | Whole command | Processor time on the PC |
| --- | --- | --- | --- |
| The suite with `pc`: 1,003 files on the console with 8 threads, 11 on the PC | 918 files pass, 96 skip themselves, 9,470 tests | 120 s | 57 s |
| `ps5-tsc`, 12 projects of the same monorepo, 20.9 MB sent | no errors | 60 s | not measured |
| `ps5-tsc`, the same again, nothing sent | no errors | 53 s | 2.5 s |
| `ps5-tsc --local`, the same, 6 at a time | no errors | 50 s | 266 s |

In a small project with two planted errors `ps5-tsc` printed exactly what `tsc` prints, on the console and with `--local`. Not measured: hours of use in a row, and what happens to a run when a game is opened in the middle of it.

With the console off and `pc.whenAway`, the same suite ran on the PC in 136 s and 794 s of processor time: 1,015 files, the same 918 passed and one failed, for a real reason.

Not tried on a console yet, only against servers on the PC that stand in for it: sending a missing daemon, and a console that goes away in the middle of a run. Not measured: the console's slow state through this tool (by hand, the same kind of suite took five to eight times the PC's time), a project with `jsdom`, more than one console.

## Limits

- **No child processes.** A test that starts a program (`child_process`, vitest's `forks` pool) fails on the console with `ENOSYS`.
- **No native add-ons.** A package with a `.node` file loses it. If the package has no fallback in JavaScript or WebAssembly, code that needs it fails.
- **No symbolic links** on the console's disk. Links to files are sent as the file; links to directories are left out and counted.
- **Only what `files` lists exists there.** A test that reads a file outside the list fails on the console and passes on the PC. `--local` shows it without the console: it runs from a copy that has only the listed files.
- **Packages loaded by a name the scan cannot see** (a name built at run time) are missing unless a `package.json` in `files` lists them or `dependencies.add` does.
- **Indirect packages can differ in version** from the project's lock file: `npm` picks them again. The packages the project names are pinned.
- **Tests with a time limit that involves the disk** can need a higher `--testTimeout`: writing files on the console is several times slower than on a PC.
- **Speed depends on the console's state.** With nothing open on it, memory is slow and a test run takes five to eight times a PC's time; with an application open behind the home screen, about twice.
- **A suite that has to pass as a whole** can take longer than its time limit in the slow state. `--if-fast` refuses the run instead. The refusal was checked by lowering the limit, not on a console in its slow state.
- **Stopping the command (Ctrl-C)** closes the connection to the daemon, and the daemon ends a job whose client went away. The watch ends a run the same way.
- **Not tried:** browser-like environments (`jsdom`, `happy-dom`; the tool sends the package when it sees one named), coverage, watch mode (the tool always runs once), vite before 8, Windows.

## The Tool's Own Tests

```
npm test
```

runs on a PC, with no console: the pieces one by one, the sync against a directory that stands in for the console, and a console that is off or goes away against small servers.
