#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ps5-tsc: check a project's types on a PlayStation 5.
import path from 'node:path';
import { loadList, typecheckAnywhere } from '../lib/typecheck.mjs';
import { seconds, UserError } from '../lib/util.mjs';

const HELP = `ps5-tsc: check a project's types on a PlayStation 5

Usage
  ps5-tsc -p <tsconfig> [-p <tsconfig> ...] [options] [-- tsc options]
  ps5-tsc -c <list.json> [options] [-- tsc options]

Does what "tsc --noEmit -p <tsconfig>" does for each project, several at once,
with the project's own TypeScript, and prints the same messages. It needs
ps5-worker's application open on the console.

Options
  -p, --project <path>  a tsconfig file, or a folder with a tsconfig.json
  -c, --config <file>   a list: { "root": "..", "projects": ["a/tsconfig.json"] }
  --threads <n>         projects checked at the same time (default: 6)
  --timeout <seconds>   limit for the whole run (default: 600)
  --wait <seconds>      how long to wait for another run (default: 1800)
  --local               run on this PC, with the same files
  -h, --help            this text

Environment
  PS5_WORKER   a checkout of ps5-worker; its client reaches the console

Exit code
  0 no errors     1 type errors     2 wrong usage
  3 console unavailable (off, paused, or the application is not open); with
    "pc.whenAway" in the list the check runs on this PC instead
  4 the run itself failed or hit its time limit
`;

const VALUE = { '-p': 'project', '--project': 'project', '-c': 'config', '--config': 'config', '--threads': 'threads', '--timeout': 'timeout', '--wait': 'wait' };

export function parseArgs(argv) {
  const options = { projects: [], args: [] };
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].startsWith('--') ? argv[i].indexOf('=') : -1;
    const name = eq > 0 ? argv[i].slice(0, eq) : argv[i];
    if (name === '--') {
      options.args.push(...argv.slice(i + 1));
      break;
    }
    if (name === '--local') options.local = true;
    else if (name === '-h' || name === '--help') options.help = true;
    else if (VALUE[name]) {
      const value = eq > 0 ? argv[i].slice(eq + 1) : argv[++i];
      if (value === undefined) throw new UserError(`${name} needs a value`);
      if (VALUE[name] === 'project') options.projects.push(value);
      else options[VALUE[name]] = value;
    } else throw new UserError(`unknown argument "${argv[i]}"; put tsc options after "--"`);
  }
  for (const key of ['threads', 'timeout', 'wait']) {
    if (options[key] === undefined) continue;
    options[key] = Number(options[key]);
    if (!Number.isInteger(options[key]) || options[key] <= 0) throw new UserError(`--${key} needs a whole number above zero`);
  }
  const bad = options.args.find((a) => /^--?(p|project|b|build|w|watch|init|noEmit)$/i.test(a));
  if (bad) throw new UserError(`${bad} cannot be passed on: this tool only checks types, one project per -p`);
  return options;
}

async function main() {
  const log = (line) => process.stderr.write(`[ps5-tsc] ${line}\n`);
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const list = options.config ? loadList(path.resolve(options.config)) : { root: process.cwd(), projects: [], args: [] };
  // Named projects stand in for the list's, with its other settings.
  const projects = options.projects.length ? options.projects : list.projects;
  if (projects.length === 0) throw new UserError('no project given: -p <tsconfig>, or -c <list.json>');
  const started = Date.now();
  const { exitCode, checks } = await typecheckAnywhere({
    pc: list.pc,
    whole: options.projects.length === 0,
    onOutput: (chunk) => process.stdout.write(chunk),
    projects,
    cwd: list.root,
    args: [...list.args, ...options.args],
    threads: options.threads ?? list.threads,
    local: options.local,
    timeoutSeconds: options.timeout,
    waitSeconds: options.wait,
    color: Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
    width: process.stdout.columns,
    log,
  });
  for (const check of checks) if (check.output) process.stdout.write(check.output);
  const failed = checks.filter((c) => c.code !== 0);
  const counted = checks.length ? `${checks.length - failed.length} of ${checks.length} projects without errors` : 'the project\'s own check on this PC';
  log(`${exitCode === 0 ? 'PASSED' : exitCode === 1 ? 'FAILED' : 'INCOMPLETE'}: ${counted} (whole command ${seconds(Date.now() - started)})${failed.length ? `; not: ${failed.map((c) => c.label).join(', ')}` : ''}`);
  return exitCode;
}

if (process.argv[1] && (await import('node:fs')).realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) {
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      if (error instanceof UserError) process.stderr.write(`[ps5-tsc] ${error.message}\n`);
      else console.error(error);
      process.exitCode = error instanceof UserError ? error.exitCode : 4;
    },
  );
}
