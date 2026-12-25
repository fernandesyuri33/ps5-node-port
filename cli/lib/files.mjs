// SPDX-License-Identifier: MIT
// The files of a project that go to the console, and their hashes.
import fs from 'node:fs';
import path from 'node:path';
import { hashBytes, matcher, UserError } from './util.mjs';

export const DEFAULT_EXCLUDE = [
  'node_modules',
  '.git',
  'dist',
  'coverage',
  '.nx',
  '.vite',
  '.turbo',
  '.cache',
  'tmp',
  '.DS_Store',
];

/**
 * Walks `include` (files or directories, relative to `root`) and returns
 * the regular files, sorted, as `{ rel, abs }`. A symbolic link to a
 * file is read through; one to a directory is left out and reported,
 * because the console's disk has no links and a link can loop.
 */
export function listFiles(root, include, exclude, { applyDefaults = true } = {}) {
  const excluded = matcher([...(applyDefaults ? DEFAULT_EXCLUDE : []), ...exclude]);
  const files = [];
  const skippedLinks = [];

  function visit(rel) {
    if (rel !== '' && excluded(rel)) return;
    const abs = path.join(root, rel);
    const link = fs.lstatSync(abs);
    let stat = link;
    if (link.isSymbolicLink()) {
      try {
        stat = fs.statSync(abs);
      } catch {
        skippedLinks.push(rel);
        return;
      }
      if (stat.isDirectory()) {
        skippedLinks.push(rel);
        return;
      }
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(abs).sort()) visit(rel === '' ? name : rel + '/' + name);
    } else if (stat.isFile()) {
      files.push({ rel, abs });
    }
  }

  for (const entry of include) {
    const rel = path.posix.normalize(entry.split(path.sep).join('/')).replace(/\/$/, '');
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new UserError(`"files" entry outside the project: ${entry}`);
    }
    if (!fs.existsSync(path.join(root, rel))) {
      throw new UserError(`"files" entry not found: ${entry} (looked in ${root})`);
    }
    visit(rel === '.' ? '' : rel);
  }
  const seen = new Set();
  const unique = files.filter((f) => !seen.has(f.rel) && seen.add(f.rel));
  unique.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files: unique, skippedLinks };
}

/** `{ rel: hash }` for a list from `listFiles`, with a prefix on each path. */
export function hashFiles(files, prefix = '') {
  const manifest = {};
  for (const file of files) manifest[prefix + file.rel] = hashBytes(fs.readFileSync(file.abs));
  return manifest;
}

/**
 * What it takes to turn `have` into `want`: both are `{ rel: hash }`.
 */
export function diffManifests(have, want) {
  const send = [];
  const remove = [];
  for (const rel of Object.keys(want)) if (have[rel] !== want[rel]) send.push(rel);
  for (const rel of Object.keys(have)) if (!(rel in want)) remove.push(rel);
  return { send, remove };
}
