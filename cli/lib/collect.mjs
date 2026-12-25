// SPDX-License-Identifier: MIT
// What a type check reads, gathered into packs: one with the project's own
// files, one with the type declarations of the packages they use. A pack is
// one file, because creating thousands of files on the console's disk is
// slow; the checker there reads from it as if it were a disk.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DEFAULT_EXCLUDE } from './files.mjs';
import { UserError } from './util.mjs';

const FORMAT = 2;
const SOURCE = /\.([cm]?tsx?|[cm]?jsx?)$/;
const DECLARATION = /\.d(\.[^/.]+)?\.[cm]?ts$|(^|\/)package\.json$/;
const posix = (p) => p.split(path.sep).join('/');

/** Every quoted word after from, import, require, import( or in a reference directive. */
const SPEC = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*(['"])([^'"\n]+)\1|\bdeclare\s+module\s+(['"])([^'"\n]+)\3|<reference\s+types\s*=\s*(['"])([^'"\n]+)\5/g;
function specifiers(text) {
  const found = new Set();
  for (const m of text.matchAll(SPEC)) found.add(m[2] ?? m[4] ?? m[6]);
  return found;
}
function packageOf(spec) {
  if (/^[./#]/.test(spec) || /^[a-z][a-z0-9+.-]*:/i.test(spec)) return null;
  const parts = spec.split('/');
  const name = spec[0] === '@' ? parts.slice(0, 2).join('/') : parts[0];
  return /^(@[\w.~-]+\/)?[\w.~-]+$/.test(name) ? name : null;
}
const typesName = (name) => '@types/' + (name[0] === '@' ? name.slice(1).replace('/', '__') : name);

/** The folder that holds the whole workspace: the outermost of git's root or a pnpm workspace. */
export function findRoot(from) {
  let found = null;
  for (let d = from; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'pnpm-workspace.yaml')) || fs.existsSync(path.join(d, '.git'))) { found = d; break; }
    if (path.dirname(d) === d) break;
  }
  return found ?? from;
}

function gitFiles(root, args) {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '-z', ...args], { maxBuffer: 1 << 28, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return out.split('\0').filter(Boolean);
  } catch (error) {
    throw new UserError(`${root}: git could not list the project's files (${String(error.stderr || error.message).trim().split('\n')[0]})`);
  }
}

/**
 * The project's files that a check can read, tracked or new. Of what git
 * ignores only TypeScript goes along, which can be generated code, and
 * never from folders of packages, builds and caches.
 */
function projectFiles(root) {
  const files = new Set(gitFiles(root, ['-co', '--exclude-standard']).filter((f) => SOURCE.test(f) || f.endsWith('.json')));
  const skip = new Set(DEFAULT_EXCLUDE);
  const visit = (rel) => {
    if (skip.has(path.posix.basename(rel)) || fs.existsSync(path.join(root, rel, '.git'))) return;
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const at = rel + '/' + e.name;
      if (e.isDirectory()) visit(at);
      else if (e.isFile() && /\.[cm]?tsx?$/.test(e.name)) files.add(at);
    }
  };
  for (const f of gitFiles(root, ['-oi', '--exclude-standard', '--directory'])) {
    if (f.endsWith('/')) {
      if (!f.split('/').some((part) => skip.has(part))) visit(f.slice(0, -1));
    } else if (/\.[cm]?tsx?$/.test(f) && !f.split('/').some((part) => skip.has(part))) files.add(f);
  }
  return [...files].sort();
}

export function collectSources(root) {
  const files = [];
  const wanted = new Set(['tslib', 'typescript']); // importHelpers and the standard library ask for these with no import written
  const json = [];
  const jsonWanted = new Set();
  for (const rel of projectFiles(root)) {
    const base = path.posix.basename(rel);
    if (rel.endsWith('.json') && base !== 'package.json' && !/^[tj]sconfig.*\.json$/.test(base)) { json.push(rel); continue; }
    let data;
    try { data = fs.readFileSync(path.join(root, rel)); } catch { continue; } // deleted, not committed yet, or a folder
    files.push({ rel, data });
    if (base === 'package.json') continue;
    const text = data.toString('utf8');
    if (rel.endsWith('.json')) {
      for (const m of text.matchAll(/"([^"\n]+)"/g)) { const p = packageOf(m[1]); if (p) wanted.add(p); }
      continue;
    }
    for (const s of specifiers(text)) {
      const p = packageOf(s);
      if (p) wanted.add(p);
      if (s.endsWith('.json')) jsonWanted.add(path.posix.basename(s));
    }
  }
  // Other JSON files can hold anything; only those some source imports go along.
  for (const rel of json) if (jsonWanted.has(path.posix.basename(rel))) files.push({ rel, data: fs.readFileSync(path.join(root, rel)) });
  return { files, wanted };
}

export function collectPackages(root, dirs, wanted) {
  const links = new Map(), files = [], names = [], done = new Set(), queue = [];
  const real = new Map();
  const rel = (abs) => posix(path.relative(root, abs));
  const tryAt = (nm, name) => {
    const at = path.join(nm, name);
    if (real.has(at)) return real.get(at);
    let target = null;
    try { target = fs.realpathSync(at); } catch { /* not there */ }
    real.set(at, target);
    if (target && !rel(target).startsWith('..')) {
      if (target !== at) links.set(rel(at), rel(target));
      if (!done.has(target)) { done.add(target); queue.push(target); }
    }
    return target;
  };
  const lookUp = (from, name) => {
    for (const n of [name, typesName(name)]) {
      for (let d = from; ; d = path.dirname(d)) {
        if (path.basename(d) !== 'node_modules' && tryAt(path.join(d, 'node_modules'), n)) break;
        if (d === root || path.dirname(d) === d) break;
      }
    }
  };
  for (const d of dirs) {
    const nm = path.join(root, d, 'node_modules');
    if (!fs.existsSync(nm)) continue;
    for (const name of wanted) { tryAt(nm, name); tryAt(nm, typesName(name)); }
    const at = path.join(nm, '@types');
    if (fs.existsSync(at)) for (const n of fs.readdirSync(at)) tryAt(nm, '@types/' + n);
  }
  while (queue.length) {
    const pkg = queue.pop();
    const need = new Set();
    const visit = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') visit(abs); continue; }
        if (!e.isFile()) continue;
        if (DECLARATION.test(e.name)) {
          const data = fs.readFileSync(abs);
          files.push({ rel: rel(abs), data });
          if (e.name !== 'package.json') for (const s of specifiers(data.toString('utf8'))) { const p = packageOf(s); if (p) need.add(p); }
        } else if (SOURCE.test(e.name)) {
          // A .ts that is not a declaration can be read; a .js only has to exist.
          if (/\.[cm]?tsx?$/.test(e.name)) files.push({ rel: rel(abs), data: fs.readFileSync(abs) });
          else names.push(rel(abs));
        }
      }
    };
    visit(pkg);
    for (const name of need) lookUp(pkg, name);
  }
  return { files, names, links: [...links], packages: done.size };
}

/** One buffer: the length of a JSON table, the table, then every file's bytes in its order. */
export function makePack({ files, names = [], links = [] }) {
  const table = Buffer.from(JSON.stringify({ format: FORMAT, files: files.map((f) => [f.rel, f.data.length]), names, links }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(table.length);
  return Buffer.concat([head, table, ...files.map((f) => f.data)]);
}
