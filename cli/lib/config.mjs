// SPDX-License-Identifier: MIT
// Reads ps5-vitest.config.json and what follows from it: the aliases and
// the vitest config that is generated for the console.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJsonc, UserError } from './util.mjs';

export const CONFIG_NAME = 'ps5-vitest.config.json';

const KNOWN = {
  top: ['name', 'root', 'files', 'exclude', 'defaultExclude', 'vitest', 'dependencies', 'threads', 'timeoutSeconds', 'stallSeconds', 'env', 'pc', 'fastMemoryNs', 'console', '$schema'],
  vitest: ['config', 'root', 'aliasesFrom', 'aliases', 'test', 'args'],
  dependencies: ['add', 'skip', 'keepTypes'],
  pc: ['files', 'retryFailed', 'command', 'threads', 'whenAway'],
  console: ['node', 'workDir', 'appThreads'],
};

function checkKeys(object, known, where) {
  for (const key of Object.keys(object ?? {})) {
    if (!known.includes(key)) throw new UserError(`${where}: unknown setting "${key}" (known: ${known.join(', ')})`);
  }
}

/** Finds the config file: the path given, or the nearest one going up. */
export function findConfig(given, cwd) {
  if (given) {
    const file = path.resolve(cwd, given);
    if (!fs.existsSync(file)) throw new UserError(`config file not found: ${file}`);
    return file;
  }
  let dir = cwd;
  for (;;) {
    const file = path.join(dir, CONFIG_NAME);
    if (fs.existsSync(file)) return file;
    const parent = path.dirname(dir);
    if (parent === dir) throw new UserError(`no ${CONFIG_NAME} here or above (${cwd}); see the README for a starting one`);
    dir = parent;
  }
}

export function loadConfig(file) {
  let raw;
  try {
    raw = parseJsonc(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new UserError(`${file}: ${error.message}`);
  }
  checkKeys(raw, KNOWN.top, file);
  checkKeys(raw.vitest, KNOWN.vitest, file + ' vitest');
  checkKeys(raw.dependencies, KNOWN.dependencies, file + ' dependencies');
  checkKeys(raw.pc, KNOWN.pc, file + ' pc');
  checkKeys(raw.console, KNOWN.console, file + ' console');
  const strings = (value) => Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string');
  if (raw.pc?.command !== undefined && !strings(raw.pc.command)) {
    throw new UserError(`${file}: "pc.command" is a list: the program and its arguments, up to vitest`);
  }
  if (raw.pc?.whenAway !== undefined && typeof raw.pc.whenAway !== 'boolean') {
    throw new UserError(`${file}: "pc.whenAway" is true or false`);
  }
  if (raw.pc?.files !== undefined && !(Array.isArray(raw.pc.files) && raw.pc.files.every((v) => typeof v === 'string'))) {
    throw new UserError(`${file}: "pc.files" is a list of patterns`);
  }

  if (typeof raw.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw.name)) {
    throw new UserError(`${file}: "name" is needed: letters, digits, ".", "_" and "-" (it names the folder on the console)`);
  }
  if (!Array.isArray(raw.files) || raw.files.length === 0) {
    throw new UserError(`${file}: "files" is needed: the files and directories the tests read, relative to the project root`);
  }
  const root = path.resolve(path.dirname(file), raw.root ?? '.');
  if (!fs.existsSync(root)) throw new UserError(`${file}: "root" does not exist: ${root}`);
  const vitest = raw.vitest ?? {};
  if (vitest.config && (vitest.aliasesFrom || vitest.aliases || vitest.test)) {
    throw new UserError(`${file}: "vitest.config" names a config written for the console; "aliasesFrom", "aliases" and "test" are for the generated one. Use one or the other`);
  }
  const posix = (p) => path.posix.normalize(String(p).split(path.sep).join('/')).replace(/\/$/, '');
  return {
    file,
    name: raw.name,
    root,
    files: raw.files,
    exclude: raw.exclude ?? [],
    defaultExclude: raw.defaultExclude !== false,
    vitest: {
      config: vitest.config ? posix(vitest.config) : null,
      root: posix(vitest.root ?? '.'),
      aliasesFrom: vitest.aliasesFrom ? posix(vitest.aliasesFrom) : null,
      aliases: vitest.aliases ?? {},
      test: vitest.test ?? {},
      args: vitest.args ?? [],
    },
    dependencies: {
      add: raw.dependencies?.add ?? [],
      skip: raw.dependencies?.skip ?? [],
      keepTypes: raw.dependencies?.keepTypes === true,
    },
    threads: Number.isInteger(raw.threads) && raw.threads > 0 ? raw.threads : 4,
    timeoutSeconds: raw.timeoutSeconds > 0 ? raw.timeoutSeconds : 900,
    stallSeconds: raw.stallSeconds >= 0 ? raw.stallSeconds : 60,
    env: raw.env ?? {},
    pc: {
      files: raw.pc?.files ?? [],
      retryFailed: raw.pc?.retryFailed === true,
      command: raw.pc?.command ?? null,
      whenAway: raw.pc?.whenAway === true,
      threads: Number.isInteger(raw.pc?.threads) && raw.pc.threads > 0 ? raw.pc.threads : 2,
    },
    fastMemoryNs: raw.fastMemoryNs > 0 ? raw.fastMemoryNs : 400,
    console: {
      node: raw.console?.node ?? '/data/ps5-node/node',
      appThreads: Number.isInteger(raw.console?.appThreads) && raw.console.appThreads > 0 ? raw.console.appThreads : 8,
      workDir: (raw.console?.workDir ?? '/data/ps5-node/work').replace(/\/$/, ''),
    },
  };
}

export function cacheDirFor(name) {
  const base = process.env.PS5_VITEST_CACHE || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ps5-vitest');
  return path.join(base, name);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One alias: `key` as tsconfig writes it, `target` relative to the project root. */
function alias(key, target) {
  if (key.endsWith('/*')) {
    return {
      find: `^${escapeRegExp(key.slice(0, -2))}/(.*)$`,
      replacement: target.replace(/\*$/, '') + '$1',
    };
  }
  return { find: `^${escapeRegExp(key)}$`, replacement: target };
}

/**
 * The aliases of a config: `compilerOptions.paths` of the tsconfig it
 * names, then its own "aliases", which win. Targets come out relative to
 * the project root, with forward slashes.
 */
export function collectAliases(config) {
  const result = new Map();
  const relative = (abs) => path.relative(config.root, abs).split(path.sep).join('/');
  if (config.vitest.aliasesFrom) {
    const file = path.join(config.root, config.vitest.aliasesFrom);
    if (!fs.existsSync(file)) throw new UserError(`"vitest.aliasesFrom" not found: ${file}`);
    const options = parseJsonc(fs.readFileSync(file, 'utf8')).compilerOptions ?? {};
    const base = path.resolve(path.dirname(file), options.baseUrl ?? '.');
    for (const [key, targets] of Object.entries(options.paths ?? {})) {
      if (Array.isArray(targets) && targets.length) result.set(key, relative(path.resolve(base, targets[0])));
    }
  }
  for (const [key, target] of Object.entries(config.vitest.aliases)) result.set(key, relative(path.resolve(config.root, target)));
  const list = [];
  for (const [key, target] of result) {
    if (target.startsWith('..')) throw new UserError(`alias "${key}" points outside the project: ${target}`);
    list.push(alias(key, target));
  }
  return list;
}

/**
 * The vitest config used on the console when the project does not bring
 * one: the project's settings from "vitest.test", its aliases written
 * out, no plugins. `base` is the directory that holds the project's
 * files where the tests run.
 */
export function generateVitestConfig({ base, vitestRoot, aliases, test }) {
  const join = (rel) => (rel === '.' || rel === '' ? base : base + '/' + rel);
  const { exclude = [], ...rest } = test;
  const lines = [
    '// Generated by ps5-vitest on every run; changes here are lost.',
    "import { configDefaults, defineConfig } from 'vitest/config';",
    '',
    'export default defineConfig({',
    `  root: ${JSON.stringify(join(vitestRoot))},`,
    '  resolve: {',
    '    alias: [',
    ...aliases.map((a) => `      { find: new RegExp(${JSON.stringify(a.find)}), replacement: ${JSON.stringify(join(a.replacement))} },`),
    '    ],',
    '  },',
    '  test: {',
    '    watch: false,',
    `    ...${JSON.stringify(rest)},`,
    `    exclude: [...configDefaults.exclude, ...${JSON.stringify(exclude)}],`,
    '  },',
    '});',
    '',
  ];
  return lines.join('\n');
}
