// SPDX-License-Identifier: MIT
// --summary: the whole output goes to a file, and the caller gets the few
// lines that matter. Everything here is taken from vitest's JSON results
// and from the tool's own messages, by fixed rules.
import fs from 'node:fs';
import path from 'node:path';
import { countResults, fileState } from './pc.mjs';

/** Outputs kept per project; the oldest go first. */
const KEEP = 10;
const MAX_FILES = 20;
const MAX_TESTS = 30;
const MAX_WIDTH = 240;

const plain = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const cut = (text, width = MAX_WIDTH) => (text.length > width ? text.slice(0, width - 3) + '...' : text);
const firstLine = (text) => cut(plain(text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '');
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The file that takes a run's output, and what the summary needs of it. */
export class OutputFile {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    const old = fs.readdirSync(dir).filter((name) => /^\d{8}-\d{6}-\d+\.log$/.test(name)).sort();
    for (const name of old.slice(0, Math.max(0, old.length - KEEP + 1))) fs.rmSync(path.join(dir, name), { force: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    this.file = path.join(dir, `${stamp}-${process.pid}.log`);
    fs.writeFileSync(this.file, '');
    /** The tool's own messages. */
    this.lines = [];
  }

  /** Output of vitest. */
  write(text) {
    fs.appendFileSync(this.file, text);
  }

  /** A message of the tool. */
  log(line) {
    this.lines.push(line);
    fs.appendFileSync(this.file, `[ps5-vitest] ${line}\n`);
  }

  /** What vitest wrote, without the tool's messages. */
  vitestLines() {
    return plain(fs.readFileSync(this.file, 'utf8')).split('\n').filter((line) => line.trim() && !line.startsWith('[ps5-vitest] '));
  }
}

/** Where in its own file a test failed, from the stack: ":12", or "". */
function lineOf(message, file) {
  const at = plain(message ?? '').indexOf(file + ':');
  const line = at < 0 ? null : /^\d+/.exec(plain(message).slice(at + file.length + 1));
  return line ? ':' + line[0] : '';
}

/** The failed files and tests, each with the first line of its error. */
function failures(files, root) {
  const lines = [];
  let tests = 0;
  let hidden = 0;
  for (const file of files.slice(0, MAX_FILES)) {
    lines.push(`  ${path.relative(root, file.name)}`);
    const failed = (file.assertionResults ?? []).filter((a) => a.status === 'failed');
    // Without a failed test the file itself could not be loaded.
    if (failed.length === 0) lines.push(`    ${firstLine(file.message) || 'failed outside its tests; see the full output'}`);
    for (const a of failed) {
      if (tests++ >= MAX_TESTS) {
        hidden++;
        continue;
      }
      const message = a.failureMessages?.[0];
      lines.push(`    ${cut(plain(a.fullName ?? a.title ?? ''))}${lineOf(message, file.name)}`, `      ${firstLine(message)}`);
    }
  }
  if (hidden) lines.push(`  and ${count(hidden, 'more failed test')} in these files`);
  if (files.length > MAX_FILES) lines.push(`  and ${count(files.length - MAX_FILES, 'more file')}`);
  return lines;
}

/**
 * The summary as text. `outcome` is what `run` returned: `exitCode`,
 * `results`, `clean` (false: an error outside any test), `onlyThere` (the
 * files that failed on the console and passed on the PC, as the console
 * reported them), `notes`, `where` and `resultsFile`.
 */
export function summarize(outcome, { root, output, ms }) {
  const { exitCode, results, clean = true, onlyThere = [], notes = [], where = 'the console', resultsFile } = outcome;
  const finished = results && exitCode !== 4;
  const word = exitCode === 0 ? 'PASSED' : finished ? 'FAILED' : 'THE RUN ITSELF FAILED';
  const lines = [];
  if (results) {
    const { files, tests } = countResults(results);
    lines.push(
      `${word}: test files ${files.passed} passed, ${files.failed} failed, ${files.skipped} skipped; ` +
        `tests ${tests.passed} passed, ${tests.failed} failed (${(ms / 1000).toFixed(0)} s)`,
    );
  } else {
    lines.push(`${word}: no results (${(ms / 1000).toFixed(0)} s)`);
  }
  for (const note of notes) lines.push(`Note: ${note}`);

  const failed = (results?.testResults ?? []).filter((f) => fileState(f) === 'failed');
  if (failed.length) lines.push('', `Failed (${count(failed.length, 'file')}):`, ...failures(failed, root));

  if (onlyThere.length) {
    lines.push('', `Failed only on ${where}, passed on this PC (${count(onlyThere.length, 'file')}):`);
    for (const f of onlyThere.slice(0, MAX_FILES)) {
      const n = (f.assertionResults ?? []).filter((a) => a.status === 'failed').length;
      lines.push(`  ${path.relative(root, f.name)}${n ? ` (${count(n, 'test')})` : ''}`);
    }
    if (onlyThere.length > MAX_FILES) lines.push(`  and ${count(onlyThere.length - MAX_FILES, 'more file')}`);
  }

  if (!finished) {
    lines.push('', 'What the tool said last:', ...output.lines.slice(-10).map((l) => '  ' + cut(l)));
  }
  if (!finished || !clean) {
    const said = output.vitestLines();
    const at = said.findLastIndex((l) => /caught \d+ unhandled error/.test(l));
    const part = at >= 0 ? said.slice(at, at + 10) : said.slice(-10);
    if (part.length) lines.push('', at >= 0 ? 'An error outside any test:' : 'What vitest said last:', ...part.map((l) => '  ' + cut(l)));
  }
  lines.push('', `Full output: ${output.file}`);
  if (results && resultsFile) lines.push(`Results: ${resultsFile}`);
  return lines.join('\n') + '\n';
}
