// Offline review of an editor download against a separate, immutable checkout.
// Never construct a server request from compact interchange data.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  index,
  changedFields,
  importGraph,
  fromText,
  reconcile,
  verifyGraph,
} from './flexo-identity.mjs';

function appliedSource(bundle) {
  assert.ok(
    bundle.format === 'sysmlv2-view-project' && bundle.version === 1,
    'Expected a version 1 editor project',
  );
  assert.ok(
    Array.isArray(bundle.documents) &&
      bundle.documents.length === 1 &&
      bundle.documents[0].name === 'generated.sysml',
    'Expected only generated.sysml',
  );
  assert.ok(
    isDeepStrictEqual(bundle.documents, bundle.drafts),
    'Unapplied drafts cannot be reviewed',
  );
  return bundle.documents[0].text;
}

function checkImport(original, compact) {
  const before = index(original);
  const after = index(compact);
  assert.ok(
    before.size === after.size &&
      [...before.keys()].every((id) => after.has(id)),
    'Interchange import changed identities',
  );
  assert.equal(
    changedFields(before, after).length,
    0,
    'Interchange import changed explicit fields',
  );
}

function replayRename(imported, source, expected, id, newName) {
  const element = index(expected).get(id);
  assert.ok(
    ['PartDefinition', 'PartUsage'].includes(element?.['@type']) &&
      element.declaredName,
    'Expected a named part UUID from the checkout',
  );
  assert.match(newName, /^[A-Za-z_][A-Za-z0-9_]*$/);
  assert.notEqual(newName, element.declaredName, 'Name is unchanged');
  using handle = imported.elementById(id);
  assert.ok(handle, 'Missing target');
  const target = imported.qualifiedName(handle);
  assert.ok(target, 'Missing qualified name');
  using resolved = imported.resolve(target);
  assert.ok(
    resolved && imported.elementId(resolved) === id,
    'Ambiguous rename target',
  );
  const operation = JSON.stringify([{ op: 'rename', target, newName }]);
  const check = JSON.parse(source.checkEdit(operation));
  assert.ok(
    check.wouldCommit && !check.findings.length,
    'Toolkit rejected rename',
  );
  assert.equal(
    JSON.parse(source.edit(operation)).findings.length,
    0,
    'Unexpected rename findings',
  );
  element.declaredName = newName;
}

export function review(library, elements, generated, bundle, rename) {
  const applied = appliedSource(bundle);
  using imported = importGraph(elements, library);
  using original = fromText(generated, library);
  const expected = reconcile(imported, original);
  checkImport(elements, expected);
  if (rename)
    replayRename(imported, original, expected, rename.id, rename.newName);
  assert.ok(
    JSON.parse(original.units())[0].text === applied,
    'Applied source differs from the requested operation',
  );

  // Re-lift the expected graph to obtain new derived IDs for the entire subtree.
  // A rename's edit idMap alone can omit anonymous descendants.
  using candidate = importGraph(expected, library);
  verifyGraph(expected, JSON.parse(candidate.toCompactJson()));
  using reopened = fromText(applied, library);
  return {
    kind: 'offline-compact-review',
    rename,
    elements: reconcile(candidate, reopened),
  };
}
