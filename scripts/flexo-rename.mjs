import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  drawingChange,
  expectedNotation,
  partNames,
  plainDrawing,
  uuid,
  verifyReadback,
} from './flexo-drawing.mjs';

export const drawing = readFileSync(
  new URL('../tests/fixtures/flexo-drawing.sysml', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');

export function checkSnapshot(snapshot, names) {
  uuid(snapshot.project);
  uuid(snapshot.branch);
  uuid(snapshot.commit);
  assert.ok(
    Array.isArray(snapshot.elements) &&
      snapshot.elements.length === 9 + 5 * names.length &&
      snapshot.count === snapshot.elements.length &&
      Number.isInteger(snapshot.pages) &&
      snapshot.pages > 0 &&
      snapshot.pages <= snapshot.count,
    'Expected the complete drawing snapshot',
  );
  const ids = snapshot.elements.map((item) => uuid(item['@id']).toLowerCase());
  assert.equal(new Set(ids).size, ids.length, 'Duplicate drawing element ID');
}

export function checkBase(before) {
  const text = before.editable ?? drawing;
  const names = partNames(text);
  const original = before.originalNames ?? partNames(drawing);
  checkSnapshot(before, names);
  assert.ok(
    before.text ===
      expectedNotation(before.elements, before.project, names, original, text),
    'Unexpected drawing notation or identity annotation',
  );
  return { text, names, original };
}

function projectBundle(text) {
  const documents = [{ name: 'generated.sysml', text }];
  return {
    format: 'sysmlv2-view-project',
    version: 1,
    documents,
    drafts: documents,
  };
}

// Reconstruct the one-document input for an independent Toolkit review.
// The commit itself always derives from the full server representation.
export async function prepareRename(before, newText) {
  const base = checkBase(before);
  const names = partNames(newText);
  assert.ok(
    plainDrawing(names, base.text) === newText,
    'A rename must preserve type spelling',
  );
  const plan = drawingChange(before, base.names, names);
  const { prepareLibrary } = await import('./flexo-identity.mjs');
  const { review } = await import('./review-flexo.mjs');
  using library = await prepareLibrary();
  const reviewed = review(
    library,
    before.elements,
    base.text,
    projectBundle(newText),
    { id: plan.element, newName: plan.newName },
  );
  return { ...plan, text: newText, reviewed };
}

export async function verifyRename(before, plan, after) {
  const base = checkBase(before);
  const names = partNames(plan.text);
  checkSnapshot(after, names);
  assert.ok(
    after.project === before.project &&
      after.branch === before.branch &&
      after.commit !== before.commit,
    'Expected a new commit on the same project and branch',
  );
  const { element, oldName, newName, oldType, newType, change } = drawingChange(
    before,
    base.names,
    names,
  );
  assert.ok(
    plan.element === element &&
      plan.oldName === oldName &&
      plan.newName === newName &&
      plan.oldType === oldType &&
      plan.newType === newType &&
      isDeepStrictEqual(plan.change, change),
    'Unexpected drawing rename plan',
  );
  verifyReadback(before.elements, change, after.elements);
  const next = { ...after, editable: plan.text, originalNames: base.original };
  checkBase(next);

  const { importGraph, prepareLibrary, verifyGraph } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using session = importGraph(after.elements, library);
  assert.equal(
    JSON.parse(session.warnings()).length,
    0,
    'Unexpected import warnings',
  );
  verifyGraph(plan.reviewed.elements, JSON.parse(session.toCompactJson()));
  return next;
}
