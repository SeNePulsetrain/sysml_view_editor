import assert from 'node:assert/strict';
import {
  maxDefinitions,
  maxParts,
  maxAttributes,
  maxTransferSteps,
  transferSequence,
} from '../src/lib/workbench/entry/drawing-source.ts';
import { checkedStructure } from './flexo-structure-identity.mjs';
import { prepareStructure, verifyStructureChange } from './flexo-structure.mjs';
import { verifySuccessor } from './flexo-save-recovery.mjs';

const declarations = new Set([
  'Package',
  'PartDefinition',
  'PartUsage',
  'AttributeUsage',
]);
// Package, root, up to four more definitions, two Drawing built-ins and members.
const maxLines = 2 * (1 + 1 + maxDefinitions + 2) + maxParts + maxAttributes;

// Generated notation may shorten names and add identity annotations. Use only
// the source fragments on declarations, then verify the entire graph, including
// the source positions and every field that is not part of the edit.
export function editableSource(elements) {
  const lines = new Map();
  function put(index, line) {
    assert.ok(
      Number.isInteger(index) &&
        index >= 1 &&
        index <= maxLines &&
        !lines.has(index),
    );
    assert.ok(
      typeof line === 'string' &&
        line.length <= 3500 &&
        line.endsWith('\n') &&
        line.indexOf('\n') === line.length - 1,
    );
    lines.set(index, line);
  }
  for (const element of elements) {
    if (!declarations.has(element['@type'])) continue;
    put(element['sysx:sourceLine'], element['sysx:sourceText']);
    if (element['sysx:hasBody'])
      put(element['sysx:sourceEndLine'], element['sysx:sourceTail']);
  }
  const ordered = Array.from({ length: lines.size }, (_, i) =>
    lines.get(i + 1),
  );
  assert.ok(ordered.every(Boolean));
  const result = ordered.join('');
  checkedStructure(result);
  return result;
}

// Check all links before reading intermediate graphs. Retain the exact
// spelling for requests and compare UUID identities when detecting cycles.
function verifiedCommits(before, current, history) {
  assert.ok(history.length > 0 && history.length <= maxTransferSteps);
  const seen = new Set([before.commit.toLowerCase()]);
  const commits = [];
  let previous = before.commit;
  for (const [index, item] of history.entries()) {
    const commit = index === history.length - 1 ? current.commit : item['@id'];
    verifySuccessor(item, before, commit, previous);
    const key = commit.toLowerCase();
    assert.ok(!seen.has(key), 'Repeated commit');
    seen.add(key);
    commits.push(commit);
    previous = commit;
  }
  return commits;
}

async function verifySteps(before, current, history, read, converter) {
  let next = before;
  const intermediate = [];
  for (const commit of verifiedCommits(before, current, history)) {
    const last = commit === current.commit;
    const snapshot = last ? current : await read(commit);
    assert.equal(snapshot.commit, commit);
    const text = editableSource(snapshot.elements);
    const remotePlan = await prepareStructure(next, text, converter);
    next = await verifyStructureChange(next, remotePlan, snapshot);
    if (!last) intermediate.push({ commit, text });
  }
  return { next, intermediate };
}

export async function previewTransfer(
  before,
  rejected,
  base,
  version,
  current,
  history,
  converter,
  read,
) {
  assert.ok(
    before.commit === base.head &&
      current.commit === version.head &&
      base.tag !== version.tag &&
      current.branch === before.branch &&
      current.project === before.project,
    'Branch mismatch',
  );
  const { next, intermediate } = await verifySteps(
    before,
    current,
    history,
    read,
    converter,
  );
  if (!rejected) return { next, intermediate };
  const transfer = transferSequence(
    before.editable ?? before.text,
    rejected.text,
    [...intermediate.map((step) => step.text), next.editable],
  );
  if (transfer && transfer.kind !== 'same') {
    const replay = await prepareStructure(next, transfer.text, converter);
    assert.ok(
      replay.element === rejected.element && replay.kind === rejected.kind,
      'The transferred change targets a different element',
    );
  }
  return { next, transfer, intermediate };
}
