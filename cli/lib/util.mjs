// SPDX-License-Identifier: MIT
// Small pure helpers: JSON with comments, glob patterns, hashes.
import { createHash } from 'node:crypto';

/** A failure the user can fix; `code` becomes the process exit code. */
export class UserError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.exitCode = code;
  }
}

/** Splits text into pieces that are JSON strings and pieces that are not. */
function pieces(text) {
  const out = [];
  let plain = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out.push({ string: false, text: plain }, { string: true, text: text.slice(i, j + 1) });
      plain = '';
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      plain += c;
      i++;
    }
  }
  out.push({ string: false, text: plain });
  return out;
}

/** JSON.parse that accepts comments and trailing commas (tsconfig files). */
export function parseJsonc(text) {
  // First pass: drop the comments. Second pass, on the result: a
  // trailing comma is in a piece that is not a string and only white
  // space separates it from the closing bracket.
  const joined = pieces(text)
    .map((p) => p.text)
    .join('');
  const clean = pieces(joined)
    .map((p) => (p.string ? p.text : p.text.replace(/,(\s*[}\]])/g, '$1')))
    .join('');
  return JSON.parse(clean);
}

function escapeRegExp(text) {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/**
 * A pattern for one entry of the tree, file or directory, by its path
 * relative to the root with forward slashes. `**` crosses directories,
 * `*` and `?` do not. A pattern without a slash matches at any depth,
 * and a trailing `/` or `/**` is dropped: a directory that matches is
 * left out with everything under it.
 */
export function globToRegExp(glob) {
  let pattern = glob.replace(/\/(\*\*)?$/, '').replace(/^\.\//, '');
  if (!pattern.includes('/')) pattern = '**/' + pattern;
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (pattern[i] === '*') {
      source += '[^/]*';
    } else if (pattern[i] === '?') {
      source += '[^/]';
    } else {
      source += escapeRegExp(pattern[i]);
    }
  }
  return new RegExp('^' + source + '$');
}

/** Says whether a relative path matches any of the patterns. */
export function matcher(globs) {
  const tests = globs.map(globToRegExp);
  return (relative) => tests.some((t) => t.test(relative));
}

export function hashBytes(data) {
  return createHash('sha1').update(data).digest('hex').slice(0, 20);
}

export function hashText(text) {
  return hashBytes(Buffer.from(text, 'utf8'));
}

/** Replaces every occurrence of a literal string. */
export function replaceAll(text, find, replacement) {
  return find ? text.split(find).join(replacement) : text;
}

export function seconds(ms) {
  return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s';
}
