import assert from 'node:assert/strict';
import { mkdir, readdir } from 'node:fs/promises';
import { checkpoint } from './flexo-checkpoint.mjs';

import { validAlias } from '../src/lib/workbench/entry/import-source.ts';

const defaultDirectory = new URL(
  '../sandbox/drawing-library/',
  import.meta.url,
);
const limit = 8;

async function slots(directory) {
  return (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && validAlias(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export async function available(alias, directory = defaultDirectory) {
  if (!validAlias(alias)) return false;
  const names = await slots(directory);
  return names.length < limit && !names.includes(alias);
}

// Only the server reserves directories. A failed or uncertain creation keeps
// its reservation so a retry cannot silently create a second project.
export async function reserve(alias, directory = defaultDirectory) {
  assert.ok(validAlias(alias), 'Invalid alias');
  const slot = new URL(alias + '/', directory);
  await mkdir(slot, { mode: 0o700 });
  return checkpoint(slot);
}

export async function openLibrary({
  directory = defaultDirectory,
  allowEmpty = false,
  original = checkpoint(),
  create,
  recover,
  open,
  warn = console.warn,
}) {
  if (create !== undefined) {
    assert.ok(validAlias(create), 'Use a new lowercase drawing alias');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const names = await slots(directory);
  assert.ok(
    names.length + Number(create !== undefined) <= limit,
    'Drawing library full',
  );
  const drawings = [];
  const slot = (name) => new URL(name + '/', directory);
  async function restore(name, journal) {
    try {
      let saved = await journal.load();
      if (!saved && name === 'demo') return;
      if (!saved && recover) saved = await recover(journal);
      assert.ok(saved);
      // A disappearing checkpoint must never turn a reopen into creation.
      // Pin the initial lookup only. Later reads, including history checks,
      // need to see completed saves and changes from other sessions.
      let opening = true;
      const current = await open({
        ...journal,
        load: async () => (opening ? saved : journal.load()),
      });
      opening = false;
      assert.equal(current.project, saved.project);
      drawings.push({ ...current, name });
    } catch {
      warn('Skipped unverifiable drawing: ' + name);
    }
  }
  await restore('demo', original);
  for (const name of names) await restore(name, checkpoint(slot(name)));
  const projects = new Set(drawings.map((d) => d.project));
  assert.equal(projects.size, drawings.length, 'Duplicate drawing checkpoint');
  if (create !== undefined) {
    const current = await open(await reserve(create, directory));
    assert.ok(!projects.has(current.project));
    drawings.push({ ...current, name: create });
  }
  assert.ok(allowEmpty || drawings.length, 'No verified drawings');
  return drawings;
}
