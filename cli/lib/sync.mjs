// SPDX-License-Identifier: MIT
// Brings the directory on the console up to date with what the tests
// need, sending only what changed since the last time.
import fs from 'node:fs';
import path from 'node:path';
import { diffManifests } from './files.mjs';
import { writeTarGz } from './tar.mjs';
import { hashText, seconds, UserError } from './util.mjs';

export const STATE_DIR = '.ps5-vitest';
/** Up to this many changed files go one upload each, with no Node start on the console. */
const DIRECT_LIMIT = 8;

/**
 * What the remote directory holds, as this tool recorded it there:
 * `{ rel: hash }`. A copy is kept on the PC and used when the id on the
 * console still matches it; with no record at all the directory counts
 * as empty, and files already there are written over.
 */
async function remoteState({ transport, remoteRoot, cacheDir }) {
  const tag = transport.kind + '-' + hashText(remoteRoot);
  const cachedState = path.join(cacheDir, `${tag}-state.json`);
  const cachedId = path.join(cacheDir, `${tag}-state.id`);
  const seenId = path.join(cacheDir, `${tag}-seen.id`);
  const save = (state, id) => {
    fs.writeFileSync(cachedState, JSON.stringify(state));
    fs.writeFileSync(cachedId, id);
  };

  fs.rmSync(seenId, { force: true });
  if (!(await transport.download(`${remoteRoot}/${STATE_DIR}/state.id`, seenId))) {
    // Either a first time or a sync that died half way: the full record decides.
    if (!(await transport.download(`${remoteRoot}/${STATE_DIR}/state.json`, cachedState))) return { state: {}, save };
    return { state: JSON.parse(fs.readFileSync(cachedState, 'utf8')), save };
  }
  const id = fs.readFileSync(seenId, 'utf8');
  if (fs.existsSync(cachedId) && fs.existsSync(cachedState) && fs.readFileSync(cachedId, 'utf8') === id) {
    return { state: JSON.parse(fs.readFileSync(cachedState, 'utf8')), save };
  }
  if (!(await transport.download(`${remoteRoot}/${STATE_DIR}/state.json`, cachedState))) return { state: {}, save };
  return { state: JSON.parse(fs.readFileSync(cachedState, 'utf8')), save };
}

/**
 * `want` is `{ rel: hash }` for everything the remote directory must
 * hold; `sources` maps each `rel` to `{ abs }` or `{ data }`. Entries of
 * `first` (the scripts that do the unpacking) always go by direct
 * upload, before anything else.
 */
export async function sync({ transport, remoteRoot, cacheDir, want, sources, first, log, dryRun = false, offline = false }) {
  const started = Date.now();
  fs.mkdirSync(cacheDir, { recursive: true });
  const { state, save } = offline ? { state: {}, save: () => {} } : await remoteState({ transport, remoteRoot, cacheDir });
  const { send, remove } = diffManifests(state, want);
  const summary = { sent: send.length, removed: remove.length, total: Object.keys(want).length, ms: 0, send, remove };
  if (dryRun || (send.length === 0 && remove.length === 0)) {
    summary.ms = Date.now() - started;
    return summary;
  }

  const stateText = JSON.stringify(want);
  const id = hashText(stateText);
  const remote = (rel) => `${remoteRoot}/${rel}`;
  const stage = path.join(cacheDir, 'stage');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  const localOf = (rel) => {
    const source = sources[rel];
    if (source.abs) return source.abs;
    const file = path.join(stage, hashText(rel));
    fs.writeFileSync(file, source.data);
    return file;
  };
  const statePath = path.join(stage, 'state.json');
  fs.writeFileSync(statePath, stateText);
  const idPath = path.join(stage, 'state.id');

  const direct = send.filter((rel) => first.includes(rel));
  const rest = send.filter((rel) => !first.includes(rel));
  for (const rel of direct) await transport.upload(localOf(rel), remote(rel));

  if (rest.length <= DIRECT_LIMIT && remove.length === 0) {
    // The id is unset first, so a sync cut short here is noticed next time.
    fs.writeFileSync(idPath, 'pending');
    await transport.upload(idPath, remote(`${STATE_DIR}/state.id`));
    for (const rel of rest) await transport.upload(localOf(rel), remote(rel));
    await transport.upload(statePath, remote(`${STATE_DIR}/state.json`));
    fs.writeFileSync(idPath, id);
    await transport.upload(idPath, remote(`${STATE_DIR}/state.id`));
  } else {
    const archive = path.join(stage, 'in.tar.gz');
    const entries = rest.map((rel) => ({ name: rel, ...sources[rel] }));
    entries.push({ name: `${STATE_DIR}/state.json`, data: Buffer.from(stateText) });
    await writeTarGz(archive, entries);
    const deleteList = path.join(stage, 'delete.txt');
    fs.writeFileSync(deleteList, remove.map((rel) => rel + '\n').join(''));
    const megabytes = fs.statSync(archive).size / (1 << 20);
    log(`sending ${rest.length} files in one archive (${megabytes.toFixed(1)} MiB)` + (remove.length ? `, removing ${remove.length}` : ''));
    await transport.upload(archive, remote(`${STATE_DIR}/in.tar.gz`));
    await transport.upload(deleteList, remote(`${STATE_DIR}/delete.txt`));
    // Creating a file on the console's disk takes 7 to 9 ms.
    const timeoutSeconds = 120 + Math.ceil((rest.length + remove.length) * 0.03);
    if (rest.length > 2000 && transport.kind === 'console') log(`unpacking on the console: about ${seconds(rest.length * 9)}`);
    let output = '';
    const result = await transport.node(
      [remote(`${STATE_DIR}/apply.cjs`), remoteRoot, remote(`${STATE_DIR}/in.tar.gz`), remote(`${STATE_DIR}/delete.txt`), id],
      { timeoutSeconds, onOutput: (chunk) => (output += chunk) },
    );
    if (result.code !== 0 || !/"applied":true/.test(output)) {
      throw new UserError(
        `unpacking failed where the tests run (${result.timedOut ? `no end in ${timeoutSeconds} s` : `exit code ${result.code}`}):\n` +
          transport.mask(output).trim().split('\n').slice(-15).join('\n'),
        4,
      );
    }
  }
  save(want, id);
  fs.rmSync(stage, { recursive: true, force: true });
  summary.ms = Date.now() - started;
  return summary;
}
