import assert from 'node:assert/strict';
import { uuid } from './flexo-drawing.mjs';
import { record } from './flexo-checkpoint.mjs';
import { readCommit } from './flexo-reader.mjs';
import { prepareStructure, verifyStructureChange } from './flexo-structure.mjs';
import { verifyImportSeed } from './flexo-import.mjs';

// Two clients can independently submit exactly the same edit. A fresh
// operation ID distinguishes their receipts even when every payload matches.
export function receiptSuffix(pending) {
  return ' [save ' + uuid(pending.attempt) + ']';
}

export function verifyReceipt(history, pending) {
  assert.ok(
    typeof history.description === 'string' &&
      history.description.endsWith(receiptSuffix(pending)),
    'Unverified save receipt',
  );
}

export function verifySuccessor(history, target, head, last) {
  assert.ok(
    history['@id'] === head &&
      history['@type'] === 'Commit' &&
      history.owningProject?.['@id'] === target.project &&
      history.previousCommit?.['@id'] === last &&
      uuid(head).toLowerCase() !== uuid(last).toLowerCase(),
    'Unexpected change history',
  );
}

// A confirmed change can reach the server just before a lost reply. Replay
// only its verification, against the saved base and the observed successor.
// No write is sent. A different edit or a second intervening commit fails.
export async function recoverChange(
  config,
  target,
  saved,
  base,
  current,
  history,
  pending,
) {
  const { project, branch, commit, tag } = saved;
  assert.ok(
    saved.version === 2 &&
      pending.project === project &&
      pending.branch === branch &&
      pending.commit === commit &&
      pending.tag === tag,
  );
  assert.ok(base.head === current.commit && base.tag !== tag);
  verifySuccessor(history, target, base.head, commit);
  verifyReceipt(history, pending);
  const previous = {
    ...(await readCommit(config, project, commit)),
    branch,
    editable: saved.editable,
    originalNames: saved.originalNames,
  };
  await verifyImportSeed(config, saved, previous);
  const plan = await prepareStructure(previous, pending.text, config.converter);
  assert.ok(plan.element === pending.element && plan.kind === pending.kind);
  const checked = await verifyStructureChange(previous, plan, current);
  assert.deepEqual(
    await target.version(),
    base,
    'Branch changed during recovery',
  );
  const next = record(target, checked, base, saved.seed, saved.importText);
  await config.journal.save(next, saved, pending);
  return next;
}
