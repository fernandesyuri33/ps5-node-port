// SPDX-License-Identifier: MIT
// The node_modules a project needs on the console: which packages its
// sources import, at the versions installed in the project, installed
// flat with npm in a cache directory and made loadable there (the
// bundler's WebAssembly build in place of its native one).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hashFiles, listFiles } from './files.mjs';
import { packageName, scanImports } from './imports.mjs';
import { hashText, matcher, UserError } from './util.mjs';

/** Bump when the steps below change what ends up in node_modules. */
const PREPARE_VERSION = 1;

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * Helper packages of the bundler's WebAssembly build, for versions where
 * what npm picks today does not work (measured: with newer ones every
 * asynchronous call of 1.0.0-rc.10 fails, on a PC too).
 */
const WASM_HELPERS = {
  '1.0.0-rc.10': {
    '@emnapi/core': '1.8.1',
    '@emnapi/runtime': '1.8.1',
    '@emnapi/wasi-threads': '1.1.0',
    '@napi-rs/wasm-runtime': '1.1.1',
    '@tybys/wasm-util': '0.10.1',
  },
};

/** Environment for the bundler's WebAssembly build, on a PC and on the console. */
export const BUNDLER_ENV = {
  PS5_WASM_MAX_PAGES: '20480',
  NAPI_RS_ASYNC_WORK_POOL_SIZE: '1',
  TOKIO_WORKER_THREADS: '1',
  RAYON_NUM_THREADS: '1',
};

/**
 * Finds `name` the way Node would from `fromDir`: the nearest
 * node_modules going up. Returns null when it is not installed.
 */
export function findInstalled(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(manifest)) {
      const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      const real = fs.realpathSync(path.dirname(manifest));
      return {
        version: pkg.version,
        realName: pkg.name ?? name,
        real,
        workspace: !real.split(path.sep).includes('node_modules'),
      };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The packages the listed files need, with the version each resolves to
 * in the project: what the code files import, and the `dependencies` of
 * every package.json among them. `isAlias(specifier)` says a specifier
 * is handled by an alias and is not a package; `scan(rel)` says whether
 * a code file is read for imports.
 */
export function collectDependencies({ files, isAlias, add = [], skip = [], root, scan = () => true }) {
  const versions = new Map(); // name -> Map(spec -> count)
  const notInstalled = new Set();
  const workspace = new Set();
  const lookups = new Map();
  const skipped = new Set(skip);

  function note(name, fromDir, listed = false) {
    if (skipped.has(name)) return;
    const key = name + '\0' + fromDir;
    if (!lookups.has(key)) lookups.set(key, findInstalled(name, fromDir));
    const found = lookups.get(key);
    if (!found) {
      notInstalled.add(name);
    } else if (found.workspace) {
      // Listed in a package.json only: nothing imports it by this name.
      if (!listed) workspace.add(name);
    } else {
      const spec = found.realName === name ? found.version : `npm:${found.realName}@${found.version}`;
      if (!versions.has(name)) versions.set(name, new Map());
      const counts = versions.get(name);
      counts.set(spec, (counts.get(spec) ?? 0) + 1);
    }
  }

  for (const file of files) {
    if (path.posix.basename(file.rel) === 'package.json') {
      // What the package says it needs when it runs: code can load these
      // by a name held in a variable, which the scan below cannot see.
      let listed = {};
      try {
        listed = JSON.parse(fs.readFileSync(file.abs, 'utf8')).dependencies ?? {};
      } catch {
        // not JSON: a fixture, nothing to learn from it
      }
      for (const name of Object.keys(listed)) if (!isAlias(name)) note(name, path.dirname(file.abs), true);
      continue;
    }
    if (!CODE.test(file.rel) || /\.d\.[cm]?ts$/.test(file.rel) || !scan(file.rel)) continue;
    const text = fs.readFileSync(file.abs, 'utf8');
    for (const specifier of scanImports(text)) {
      if (isAlias(specifier)) continue;
      const name = packageName(specifier);
      if (name) note(name, path.dirname(file.abs));
    }
    // A test environment named in a comment or in a config is a package too.
    const environment = /@vitest-environment\s+(jsdom|happy-dom)\b|\benvironment\s*:\s*['"](jsdom|happy-dom)['"]/.exec(text);
    if (environment) note(environment[1] ?? environment[2], path.dirname(file.abs));
  }
  for (const name of add) note(name, root);

  const dependencies = {};
  const conflicts = [];
  for (const [name, counts] of [...versions].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    dependencies[name] = ranked[0][0];
    if (ranked.length > 1) conflicts.push(`${name}: ${ranked.map((r) => r[0]).join(', ')} (using ${ranked[0][0]})`);
  }
  for (const name of Object.keys(dependencies)) notInstalled.delete(name);
  return {
    dependencies,
    notInstalled: [...notInstalled].sort(),
    workspace: [...workspace].sort(),
    conflicts,
  };
}

/** vitest, vite and the bundler as the project has them installed. */
export function toolVersions(fromDir) {
  const vitest = findInstalled('vitest', fromDir);
  if (!vitest) throw new UserError(`vitest is not installed in the project (looked up from ${fromDir})`);
  const vite = findInstalled('vite', vitest.real);
  if (!vite) throw new UserError('vite is not installed next to vitest');
  const rolldown = findInstalled('rolldown', vite.real);
  if (!rolldown) {
    throw new UserError(
      `the project uses vite ${vite.version}, whose bundlers (esbuild, rollup) are native programs. ` +
        'Only vite 8 or later, which uses rolldown, has been run on the console.',
    );
  }
  return { vitest: vitest.version, vite: vite.version, rolldown: rolldown.version };
}

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...options });
  if (result.error) throw new UserError(`cannot run ${command}: ${result.error.message}`, 4);
  return result;
}

function removeNative(modules) {
  const removed = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.node')) {
        fs.rmSync(full);
        const parts = path.relative(modules, full).split(path.sep);
        removed.add(parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
      }
    }
  };
  walk(modules);
  return [...removed].sort();
}

function patchLoader(modules) {
  const loader = path.join(modules, '@rolldown/binding-wasm32-wasi/rolldown-binding.wasi.cjs');
  if (!fs.existsSync(loader)) throw new UserError(`the bundler's WebAssembly build was not installed (${loader})`, 4);
  const text = fs.readFileSync(loader, 'utf8');
  if (text.includes('PS5_WASM_MAX_PAGES')) return;
  // Stock: 65536 pages (4 GiB), reserved at once, more than the console
  // gives one process together with everything else.
  const patched = text.replace(
    /^([ \t]+)maximum: 65536,$/m,
    '$1maximum: Number(process.env.PS5_WASM_MAX_PAGES) || 65536,',
  );
  if (patched === text) throw new UserError(`the bundler's loader changed: no "maximum: 65536" line in ${loader}`, 4);
  fs.writeFileSync(loader, patched);
}

function smokeTest(dir) {
  const smoke = path.join(dir, 'smoke');
  fs.rmSync(smoke, { recursive: true, force: true });
  fs.mkdirSync(smoke);
  fs.writeFileSync(
    path.join(smoke, 'smoke.test.ts'),
    "import { expect, test } from 'vitest';\nconst one: number = 1;\ntest('typescript runs', () => expect(one).toBe(1));\n",
  );
  const result = run(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', '--root', smoke, '--pool=threads', '--maxWorkers=1'],
    { cwd: dir, env: { ...process.env, ...BUNDLER_ENV, NAPI_RS_FORCE_WASI: '1', NO_COLOR: '1' }, timeout: 120000 },
  );
  fs.rmSync(smoke, { recursive: true, force: true });
  if (result.status !== 0) {
    throw new UserError(
      'the prepared node_modules does not run a one-line TypeScript test on this PC, so it will not on the console:\n' +
        (result.stdout + result.stderr).trim().split('\n').slice(-25).join('\n'),
      4,
    );
  }
}

/**
 * Makes `<cacheDir>/deps/node_modules` hold `dependencies` in a form the
 * console can load, and returns its manifest (`{ 'node_modules/...': hash }`)
 * with the absolute path of each file. Reuses the last result when the
 * list did not change.
 */
export function prepareDependencies({ cacheDir, dependencies, tools, keepTypes = false, log }) {
  const dir = path.join(cacheDir, 'deps');
  const all = {
    ...dependencies,
    vitest: tools.vitest,
    vite: tools.vite,
    rolldown: tools.rolldown,
    '@rolldown/binding-wasm32-wasi': tools.rolldown,
    ...(WASM_HELPERS[tools.rolldown] ?? {}),
  };
  const sorted = Object.fromEntries(Object.entries(all).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  const key = hashText(JSON.stringify({ PREPARE_VERSION, keepTypes, sorted }));
  const keyFile = path.join(dir, 'prepared.key');
  const manifestFile = path.join(dir, 'manifest.json');
  const modules = path.join(dir, 'node_modules');

  if (fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key && fs.existsSync(manifestFile)) {
    return { dir, manifest: JSON.parse(fs.readFileSync(manifestFile, 'utf8')), fresh: false };
  }

  log(`installing ${Object.keys(sorted).length} packages for the console with npm (once per change of dependencies)`);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(keyFile, { force: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'ps5-vitest-deps', private: true, dependencies: sorted }, null, 2) + '\n',
  );
  // --force: the WebAssembly build declares a CPU that is not this PC's.
  const npm = run(
    'npm',
    ['install', '--force', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'],
    { cwd: dir, timeout: 15 * 60000 },
  );
  if (npm.status !== 0) {
    throw new UserError('npm install failed:\n' + (npm.stdout + npm.stderr).trim().split('\n').slice(-25).join('\n'), 4);
  }
  const installed = findInstalled('rolldown', dir);
  if (!installed || installed.version !== tools.rolldown) {
    throw new UserError(`npm installed rolldown ${installed?.version}, the project has ${tools.rolldown}`, 4);
  }

  const native = removeNative(modules);
  for (const name of ['.bin', '.vite', '.vite-temp']) fs.rmSync(path.join(modules, name), { recursive: true, force: true });
  patchLoader(modules);
  smokeTest(dir);
  for (const name of ['.vite', '.vite-temp']) fs.rmSync(path.join(modules, name), { recursive: true, force: true });

  // Type declarations, source maps and READMEs are most of the files and
  // none is read when tests run; each file costs about 9 ms to create on
  // the console. TypeScript's own declarations stay: its compiler reads them.
  const exclude = keepTypes
    ? []
    : ['node_modules/**/*.d.ts', 'node_modules/**/*.d.mts', 'node_modules/**/*.d.cts', 'node_modules/**/*.map', 'node_modules/**/*.md'];
  const { files, skippedLinks } = listFiles(dir, ['node_modules'], [], { applyDefaults: false });
  const leftOut = matcher(exclude);
  const kept = files.filter((f) => f.rel.startsWith('node_modules/typescript/') || !leftOut(f.rel));
  const manifest = hashFiles(kept);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(keyFile, key);
  const others = native.filter((name) => !/^(@rolldown\/|lightningcss|fsevents)/.test(name));
  if (others.length) {
    log(`warning: native parts removed from ${others.join(', ')}; code that needs them will fail on the console`);
  }
  if (skippedLinks.length) log(`warning: ${skippedLinks.length} symbolic links in node_modules left out`);
  log(`node_modules for the console: ${kept.length} files (${files.length - kept.length} declarations, maps and READMEs left out)`);
  return { dir, manifest, fresh: true };
}
