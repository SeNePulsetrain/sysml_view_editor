import assert from 'node:assert/strict';
import { maxTransferSteps } from '../src/lib/workbench/entry/drawing-source.ts';
import { uuid } from './flexo-drawing.mjs';
import { verifySuccessor } from './flexo-save-recovery.mjs';

// Walk only the links of the selected project, from the observed branch head
// back to the exact checkpoint. Check metadata before loading any old graph.
export async function readTransferHistory(before, head, read) {
  // Only an exact checkpoint match ends the walk. Its UUID under a
  // different spelling must never be treated as another revision.
  const seen = new Set([uuid(before.commit).toLowerCase()]);
  const history = [];
  let commit = uuid(head);
  assert.notEqual(commit, before.commit);
  while (commit !== before.commit) {
    const key = commit.toLowerCase();
    assert.ok(
      !seen.has(key) && history.length < maxTransferSteps,
      'No verified path to checkpoint',
    );
    seen.add(key);
    const item = await read(commit);
    const parent = uuid(item.previousCommit?.['@id']);
    verifySuccessor(item, before, commit, parent);
    history.unshift(item);
    commit = parent;
  }
  return history;
}
