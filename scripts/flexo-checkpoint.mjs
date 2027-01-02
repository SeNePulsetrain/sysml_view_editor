import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  link,
  mkdir,
  readFile,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { uuid, partNames } from './flexo-drawing.mjs';
import { identifier } from '../src/lib/workbench/entry/drawing-source.ts';
import {
  checkedStructure,
  originalSource,
} from './flexo-structure-identity.mjs';
import { drawing } from './flexo-rename.mjs';

export const description = 'Disposable conditional-commit exercise';

export function emptyModel(packageName, rootName) {
  for (const name of [packageName, rootName])
    assert.ok(
      typeof name === 'string' && identifier.test(name),
      'Invalid model name',
    );
  assert.ok(
    packageName !== 'Drawing' && packageName !== rootName,
    'Reserved model name',
  );
  return 'package ' + packageName + ' {\n    part def ' + rootName + ';\n}\n';
}

// Reconstruct the one permitted seed from the verified structure. On resume
// it must also equal the server's immutable initial notation.
export function seedSource(text) {
  const { packageName, owners } = checkedStructure(text);
  return packageName === 'Drawing'
    ? drawing
    : emptyModel(packageName, owners[0]);
}

function validateImport(data) {
  const seed = checkedStructure(data.importText);
  assert.notEqual(seed.packageName, 'Drawing');
  const current = checkedStructure(
    originalSource(data.editable, data.originalNames),
  );
  assert.equal(current.packageName, seed.packageName);
  assert.deepEqual(current.owners.slice(0, seed.owners.length), seed.owners);
  for (const owner of seed.owners) {
    for (const kind of ['parts', 'attributes']) {
      const names = (model) =>
        model[kind]
          .filter((item) => item.owner === owner)
          .map((item) => item.name);
      const old = names(seed);
      assert.deepEqual(names(current).slice(0, old.length), old);
    }
  }
  if (data.commit === data.seed) {
    assert.equal(data.editable, data.importText);
    assert.deepEqual(
      data.originalNames,
      seed.parts.map((part) => part.name),
    );
  }
  return data;
}

function validate(data) {
  assert.ok(
    (data.version === 1 && Object.keys(data).length === 9) ||
      (data.version === 2 &&
        Object.keys(data).length === 10 &&
        typeof data.importText === 'string'),
    'Invalid checkpoint version',
  );
  for (const key of ['project', 'branch', 'commit', 'seed']) uuid(data[key]);
  assert.ok(data.name.startsWith('Drawing-') && uuid(data.name.slice(8)));
  assert.ok(
    typeof data.tag === 'string' && /^"[a-zA-Z0-9_:-]+"$/.test(data.tag),
    'Expected a strong tag',
  );
  if (data.version === 2) return validateImport(data);
  originalSource(data.editable, data.originalNames);
  if (seedSource(data.editable) !== drawing) return data;
  const original = data.originalNames;
  const seed = partNames(drawing);
  assert.ok(
    seed.every((name, i) => original[i] === name),
    'Unrecognized original model',
  );
  return data;
}

export function record(target, snapshot, version, seed, importText) {
  assert.ok(
    version.head === snapshot.commit &&
      target.project === snapshot.project &&
      target.branch === snapshot.branch,
  );
  return validate({
    ...(importText === undefined ? { version: 1 } : { version: 2, importText }),
    name: target.name,
    project: target.project,
    branch: target.branch,
    seed,
    commit: snapshot.commit,
    tag: version.tag,
    editable: snapshot.editable ?? drawing,
    originalNames: snapshot.originalNames ?? partNames(drawing),
  });
}

export function sameProject(saved, project) {
  validate(saved);
  assert.ok(
    project['@type'] === 'Project' &&
      project['@id'] === saved.project &&
      project.defaultBranch?.['@id'] === saved.branch &&
      project.name === saved.name &&
      project.description === description,
    'Drawing project does not match',
  );
}

// An intent is durable before the first model commit. It never authorizes a
// retry. A restart can only inspect that exact new project using GET requests.
function validIntent(data) {
  assert.ok(data.version === 1 && Object.keys(data).length === 7);
  for (const field of ['project', 'branch', 'initial']) uuid(data[field]);
  assert.ok(data.name.startsWith('Drawing-') && uuid(data.name.slice(8)));
  assert.ok(
    typeof data.tag === 'string' && /^"[a-zA-Z0-9_:-]+"$/.test(data.tag),
  );
  assert.notEqual(checkedStructure(data.text).packageName, 'Drawing');
  return data;
}

async function readPrivate(file) {
  let bytes;
  try {
    bytes = await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  assert.ok(bytes.length <= 16384, 'Unexpected checkpoint size');
  const data = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  );
  assert.ok(
    data.version === 2 || bytes.length <= 8192,
    'Unexpected checkpoint size',
  );
  return data;
}

function validateSave(data) {
  // Old pending records have no operation identity. Preserve them for manual
  // inspection instead of attributing another writer's commit to this client.
  assert.ok(data.version === 2 && Object.keys(data).length === 9);
  uuid(data.attempt);
  for (const field of ['project', 'branch', 'commit', 'element'])
    uuid(data[field]);
  assert.ok(
    typeof data.tag === 'string' && /^"[a-zA-Z0-9_:-]+"$/.test(data.tag),
  );
  assert.ok(
    [
      'rename',
      'addition',
      'retype',
      'definition',
      'attribute',
      'value',
    ].includes(data.kind),
  );
  assert.notEqual(checkedStructure(data.text).packageName, 'Drawing');
  return data;
}

function sameDestination(expected, next) {
  assert.ok(
    expected.name === next.name &&
      expected.project === next.project &&
      expected.branch === next.branch,
    'Unrelated checkpoint destination',
  );
}

function advanced(next, commit, tag) {
  return next.commit.toLowerCase() !== commit.toLowerCase() && next.tag !== tag;
}

function verifyImportIntent(intent, next) {
  sameDestination(intent, next);
  assert.ok(
    next.version === 2 &&
      next.importText === intent.text &&
      next.commit === next.seed &&
      advanced(next, intent.initial, intent.tag),
    'Unrelated pending import',
  );
}

function verifyReplacement(previous, next) {
  sameDestination(previous, next);
  assert.ok(
    previous.version === next.version &&
      previous.seed === next.seed &&
      previous.importText === next.importText,
    'Unexpected checkpoint origin',
  );
  if (previous.version === 2)
    assert.ok(
      advanced(next, previous.commit, previous.tag),
      'Expected a new import revision',
    );
}

function verifyCleanup(entry, saved) {
  // A rejected request leaves the original checkpoint in place. A verified
  // save replaces it before cleanup. Preserve the intent in any other state.
  assert.ok(
    saved?.version === 2 &&
      saved.project === entry.project &&
      saved.branch === entry.branch &&
      (saved.commit === entry.commit
        ? saved.tag === entry.tag
        : advanced(saved, entry.commit, entry.tag) &&
          saved.editable === entry.text),
    'Unexpected checkpoint during save cleanup',
  );
}

function changeLog(dir, load) {
  const file = new URL('pending-change.json', dir);
  async function pendingChange() {
    const data = await readPrivate(file);
    return data === undefined ? undefined : validateSave(data);
  }
  async function beginChange(saved, plan) {
    assert.equal(saved.version, 2);
    assert.deepEqual(await load(), saved, 'Import checkpoint has changed');
    const { project, branch, commit, tag } = saved;
    const { text, element, kind } = plan;
    const data = validateSave({
      version: 2,
      attempt: randomUUID(),
      project,
      branch,
      commit,
      tag,
      text,
      element,
      kind,
    });
    await writeFile(file, JSON.stringify(data), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    return data;
  }
  async function finishChange(entry, expected) {
    assert.deepEqual(await pendingChange(), entry, 'Unexpected pending change');
    const saved = await load();
    if (expected)
      assert.deepEqual(saved, expected, 'Checkpoint changed during recovery');
    verifyCleanup(entry, saved);
    await unlink(file);
  }
  return { pendingChange, beginChange, finishChange };
}

// Atomic replacement protects readers. Serialize the preceding checks too,
// including across processes opening the same private checkpoint. Never
// break a lock automatically, even if a process appears to have exited.
async function updateCheckpoint(dir, action) {
  const lock = new URL('checkpoint.lock/', dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(lock, { mode: 0o700 });
  try {
    return await action();
  } finally {
    await rmdir(lock);
  }
}

// Private launch state, never a project file. A missing file starts a new
// exercise. A damaged or stale file must not cause another project to open.
export function checkpoint(
  dir = new URL('../sandbox/drawing/', import.meta.url),
) {
  const file = new URL('checkpoint.json', dir);
  const intent = new URL('pending-import.json', dir);
  async function load() {
    const data = await readPrivate(file);
    if (data !== undefined) return validate(data);
    assert.ok(
      (await log.pendingChange()) === undefined,
      'Missing checkpoint for pending change',
    );
  }
  async function begin({ name, project, branch }, { head, tag }, text) {
    assert.equal(await load(), undefined);
    const data = validIntent({
      version: 1,
      name,
      project,
      branch,
      initial: head,
      tag,
      text,
    });
    await writeFile(intent, JSON.stringify(data), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
  }
  async function pending() {
    const data = await readPrivate(intent);
    return data === undefined ? undefined : validIntent(data);
  }
  const log = changeLog(dir, load);
  // A Windows reader can briefly prevent replacement. Keep the existing
  // lock throughout and retry only the local rename of the flushed bytes.
  async function replace(temp, bytes, previous, pendingChange) {
    const delays = [25, 50, 100];
    for (let i = 0; ; i++) {
      try {
        return await rename(temp, file);
      } catch (error) {
        if (
          process.platform !== 'win32' ||
          !['EPERM', 'EBUSY'].includes(error.code) ||
          i >= delays.length
        )
          throw error;
      }
      await delay(delays[i]);
      assert.deepEqual(
        await load(),
        previous,
        'Another session changed the checkpoint',
      );
      assert.deepEqual(
        await log.pendingChange(),
        pendingChange,
        'Unexpected pending change',
      );
      assert.ok(
        (await readFile(temp)).equals(bytes),
        'Prepared checkpoint changed',
      );
    }
  }
  async function save(next, previous, pendingChange) {
    validate(next);
    if (previous) {
      assert.deepEqual(
        await load(),
        previous,
        'Another session changed the checkpoint',
      );
      verifyReplacement(previous, next);
    } else {
      const initial = await pending();
      if (initial) verifyImportIntent(initial, next);
    }
    assert.deepEqual(
      await log.pendingChange(),
      pendingChange,
      'Unexpected pending change',
    );
    if (pendingChange)
      assert.ok(
        previous?.version === 2 &&
          pendingChange.project === previous.project &&
          pendingChange.branch === previous.branch &&
          pendingChange.commit === previous.commit &&
          pendingChange.tag === previous.tag &&
          pendingChange.text === next.editable,
        'Unrelated pending change',
      );
    const temp = new URL(randomUUID() + '.tmp', dir);
    const bytes = Buffer.from(JSON.stringify(next));
    await writeFile(temp, bytes, {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    try {
      if (previous) await replace(temp, bytes, previous, pendingChange);
      else {
        await link(temp, file);
        if (next.version === 2)
          await unlink(intent).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
          });
      }
    } finally {
      await unlink(temp).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }
  const exclusive =
    (action) =>
    (...args) =>
      updateCheckpoint(dir, () => action(...args));
  return {
    load,
    save: exclusive(save),
    begin: exclusive(begin),
    pending,
    pendingChange: log.pendingChange,
    beginChange: exclusive(log.beginChange),
    finishChange: exclusive(log.finishChange),
  };
}
