#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ps5-vitest: run a project's vitest tests on a PlayStation 5.
import fs from 'node:fs';
import path from 'node:path';
import { cacheDirFor, CONFIG_NAME, findConfig, loadConfig } from '../lib/config.mjs';
import { toolVersions } from '../lib/deps.mjs';
import { plan, run, warnings } from '../lib/run.mjs';
import { OutputFile, summarize } from '../lib/summary.mjs';
import { ConsoleTransport } from '../lib/transport.mjs';
import { describePause, pause, readPause, resume } from '../lib/pause.mjs';
import { UserError } from '../lib/util.mjs';

const HELP = `ps5-vitest: run a project's vitest tests on a PlayStation 5

Usage
  ps5-vitest [run] [options] [vitest arguments]   send what changed, run, bring results back
  ps5-vitest sync [options]                       only bring the console up to date
  ps5-vitest doctor [options]                     check the PC, the project and the console
  ps5-vitest init                                 write a starting ${CONFIG_NAME} here
  ps5-vitest pause [reason]                       keep every run on this PC off the console
  ps5-vitest resume                               let runs use the console again

Options
  -c, --config <file>   the project's ${CONFIG_NAME} (default: nearest one going up)
  --threads <n>         test threads on the console (default: "threads" of the config, or 4;
                        "console.appThreads", or 8, in ps5-worker's application)
  --timeout <seconds>   limit for the test run (default: "timeoutSeconds", or 900)
  --summary             print only the result and what failed, a few lines; the
                        whole output goes to a file, named at the end
  --json <file>         where to write vitest's JSON results, with this PC's paths
  --local               run in a directory of this PC instead of the console,
                        with the same files and settings
  --no-sync             run with what the console already has
  --dry-run             show what would be sent; change nothing
  --wait <seconds>      how long to wait for another ps5-vitest run (default: 1800)
  --if-fast             give up with exit code 3 when the console is in its slow
                        state (no application open on it), before sending anything
  --verbose             more detail
  -h, --help            this text

Anything else goes to vitest as it is: a file name to filter by, -t <pattern>,
--testTimeout=20000, --bail=1. Put vitest arguments after "--" when one of them
has the same name as an option above.

Environment
  PS5_WORKER   a checkout of ps5-worker; its client reaches the console
  PS5_HOST     the console's address, when not in PS5_WORKER's .env
  PS5_APP      0: do not use ps5-worker's application even when it is open

Exit code
  0 all tests passed     1 tests failed     2 wrong usage or configuration
  3 console unavailable (off, busy, paused, or slow with --if-fast); with
    "pc.whenAway" in the config the tests run on this PC instead
  4 the run itself failed, hit its time limit, or stopped twice
`;

const COMMANDS = ['run', 'sync', 'doctor', 'init', 'pause', 'resume', 'help'];
const VALUE = { '-c': 'config', '--config': 'config', '--threads': 'threads', '--timeout': 'timeout', '--json': 'json', '--wait': 'wait' };
const FLAG = { '--local': 'local', '--no-sync': 'noSync', '--dry-run': 'dryRun', '--if-fast': 'ifFast', '--summary': 'summary', '--verbose': 'verbose', '-h': 'help', '--help': 'help' };

export function parseArgs(argv) {
  const options = { command: 'run', vitestArgs: [] };
  let i = 0;
  if (COMMANDS.includes(argv[0])) options.command = argv[i++];
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      options.vitestArgs.push(...argv.slice(i + 1));
      break;
    }
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    if (VALUE[name]) {
      const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined) throw new UserError(`${name} needs a value`);
      options[VALUE[name]] = value;
    } else if (FLAG[arg]) {
      options[FLAG[arg]] = true;
    } else {
      // "-c file run" would quietly run only the test files named like "run".
      if (options.vitestArgs.length === 0 && COMMANDS.includes(arg)) {
        throw new UserError(`the command "${arg}" goes first, before the options; to filter test files by that word, put it after "--"`);
      }
      options.vitestArgs.push(arg);
    }
  }
  for (const key of ['threads', 'timeout', 'wait']) {
    if (options[key] === undefined) continue;
    const value = Number(options[key]);
    if (!Number.isInteger(value) || value <= 0) throw new UserError(`--${key} needs a whole number above zero`);
    options[key] = value;
  }
  return options;
}

const log = (line) => process.stderr.write(`[ps5-vitest] ${line}\n`);

function init(cwd) {
  const file = path.join(cwd, CONFIG_NAME);
  if (fs.existsSync(file)) throw new UserError(`${file} is already there`);
  const present = (names) => names.filter((name) => fs.existsSync(path.join(cwd, name)));
  const files = [
    ...present(['src', 'lib', 'test', 'tests', '__tests__']),
    ...present(['package.json']),
    ...fs.readdirSync(cwd).filter((name) => /^tsconfig.*\.json$/.test(name) || /^vitest\.(config|setup)\./.test(name)),
  ];
  const name = path.basename(cwd).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'project';
  fs.writeFileSync(file, JSON.stringify({ name, files }, null, 2) + '\n');
  log(`wrote ${file}; check "files": everything the tests read has to be listed`);
}

async function doctor(options) {
  let failed = false;
  const check = (ok, text) => {
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${text}\n`);
    if (!ok) failed = true;
  };
  check(Number(process.versions.node.split('.')[0]) >= 20, `Node ${process.versions.node} on this PC (20 or later)`);

  let config = null;
  try {
    config = loadConfig(findConfig(options.config, process.cwd()));
    check(true, `config ${config.file}`);
  } catch (error) {
    check(false, error.message);
  }
  if (config) {
    try {
      const tools = toolVersions(path.join(config.root, config.vitest.root));
      check(true, `vitest ${tools.vitest}, vite ${tools.vite}, rolldown ${tools.rolldown} in the project`);
      const planned = plan(config, { local: false, log: () => {} });
      check(true, `${planned.files.length} project files, ${Object.keys(planned.collected.dependencies).length} packages imported`);
      for (const line of warnings(planned)) process.stdout.write(`note  ${line}\n`);
    } catch (error) {
      check(false, error.message);
    }
  }

  const paused = readPause();
  check(!paused, paused ? describePause(paused) : 'the console is not paused on this PC');

  let transport = null;
  try {
    transport = new ConsoleTransport({ nodePath: config?.console.node ?? '/data/ps5-node/node' });
    check(true, 'PS5_WORKER names a ps5-worker checkout');
  } catch (error) {
    check(false, error.message);
  }
  if (transport && !paused) {
    try {
      const status = await transport.status();
      check(true, `the console answers (daemon ${status.version ?? '?'}, ${status.jobs_active ?? '?'} job(s) running)`);
      const inApp = await transport.findApp();
      process.stdout.write(`note  ps5-worker's application is ${inApp ? 'open: tests run in it' : 'not open, or busy: tests run through the daemon'}\n`);
      let output = '';
      const result = await transport.node(['-p', 'process.version'], { timeoutSeconds: 30, onOutput: (chunk) => (output += chunk) });
      check(result.code === 0 && /^v\d+/.test(output.trim()), `Node on the console ${inApp ? 'in the application' : `at ${transport.nodePath}`}: ${transport.mask(output).trim() || result.note || 'no answer'}`);
    } catch (error) {
      check(false, error.message);
    }
  }
  return failed ? 3 : 0;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || options.command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (options.command === 'init') {
    init(process.cwd());
    return 0;
  }
  if (options.command === 'doctor') return doctor(options);
  if (options.command === 'pause') {
    log(describePause(pause(options.vitestArgs.join(' '))));
    return 0;
  }
  if (options.command === 'resume') {
    log(resume() ? 'runs on this PC can use the console again' : 'the console was not paused');
    return 0;
  }

  const config = loadConfig(findConfig(options.config, process.cwd()));
  // A dry run and a sync are short, and have no results to sum up.
  const output = options.summary && options.command === 'run' && !options.dryRun ? new OutputFile(path.join(cacheDirFor(config.name), 'output')) : null;
  if (output) {
    process.env.NO_COLOR = '1';
    log(`the whole output goes to ${output.file}`);
  }
  const started = Date.now();
  const outcome = await run(config, {
    log: output ? (line) => output.log(line) : log,
    write: output ? (text) => output.write(text) : undefined,
    local: options.local === true,
    noSync: options.noSync === true,
    dryRun: options.dryRun === true,
    verbose: options.verbose === true,
    ifFast: options.ifFast === true,
    syncOnly: options.command === 'sync',
    threads: options.threads,
    timeoutSeconds: options.timeout,
    waitSeconds: options.wait,
    json: options.json,
    vitestArgs: options.vitestArgs,
  });
  if (output) process.stdout.write(summarize(outcome, { root: config.root, output, ms: Date.now() - started }));
  return outcome.exitCode;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  // Leaving through process.exit lets the lock be released.
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      if (error instanceof UserError) {
        log(error.message);
        process.exitCode = error.exitCode;
      } else {
        console.error(error);
        process.exitCode = 4;
      }
    },
  );
}
