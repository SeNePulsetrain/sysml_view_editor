import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { structureChange } from '../src/lib/workbench/entry/drawing-source.ts';
import { commitData, uuid } from './flexo-drawing.mjs';
import { drawing } from './flexo-rename.mjs';
import {
  checkedStructure,
  idMap,
  nextOriginals,
  packageRoot,
  projection,
  verifyProjection,
} from './flexo-structure-identity.mjs';
import { declaration, reviewStructure } from './flexo-structure-graph.mjs';

const seedNames = checkedStructure(drawing).parts.map((p) => p.name);

function editableSource(before) {
  // A fresh legacy checkout has only the exact, unannotated Drawing seed.
  if (!('editable' in before) && before.text === drawing) return drawing;
  return before.editable;
}

export async function verifyStructureBase(before, converter) {
  const text = editableSource(before);
  const { packageName } = checkedStructure(text);
  const root = packageRoot(before.elements);
  assert.equal(root.declaredName, packageName, 'Checkout package mismatch');
  const originals =
    text === drawing && !('originalNames' in before)
      ? seedNames
      : before.originalNames;
  const scoped = 'sysx:projectId' in root;
  uuid(before.project);
  uuid(before.branch);
  uuid(before.commit);
  if (packageName === 'Drawing')
    assert.ok(
      Array.isArray(originals) &&
        seedNames.every((name, i) => originals[i] === name),
      'Unexpected seed names',
    );
  const expected = await projection(
    text,
    originals,
    before.project,
    scoped,
    converter,
  );
  verifyProjection(before, expected);
  return { text, originals, scoped, packageName };
}

// The explicit graph has already been checked independently. The full API
// representation also carries source coordinates, mirrors and derived links.
// Refuse changes to other fields even if the compact representation omits them.
function allowedFields(element, edit, target, ownerPath) {
  const type = element['@type'];
  const isTarget = element['@id'] === target['@id'];
  if (edit.kind === 'rename') {
    if (type === 'Package') return ['sysx:projectId'];
    if (isTarget)
      return [
        'name',
        'declaredName',
        'qualifiedName',
        'sysx:sourceText',
        'sysx:sourceEndColumn',
      ];
    if (element['@id'] === target.owningRelationship['@id'])
      return ['memberName', 'ownedMemberName'];
    return [];
  }
  if (edit.kind === 'value') {
    if (isTarget) return ['sysx:sourceText', 'sysx:sourceEndColumn'];
    if (element['@id'] === target.value['@id'])
      return ['value', 'sysx:sourceText'];
    return [];
  }
  if (edit.kind === 'retype') {
    if (isTarget)
      return [
        'sysx:sourceText',
        'sysx:sourceEndColumn',
        'type',
        'definition',
        'itemDefinition',
        'partDefinition',
        'occurrenceDefinition',
        'usage',
      ];
    if (
      type === 'FeatureTyping' &&
      element.typedFeature?.['@id'] === target['@id']
    )
      return ['type', 'general', 'target', 'relatedElement'];
    return [];
  }
  if (type === 'Package')
    return edit.kind === 'definition'
      ? [
          'sysx:sourceEndLine',
          'ownedMember',
          'ownedMembership',
          'ownedRelationship',
          'ownedElement',
        ]
      : ['sysx:sourceEndLine'];
  const fields = ['sysx:sourceLine', 'sysx:sourceEndLine'];
  if (type === 'PartUsage') return [...fields, 'usage'];
  if (type === 'PartDefinition' && element.qualifiedName === ownerPath)
    return [
      ...fields,
      'sysx:sourceText',
      'sysx:sourceEndColumn',
      'sysx:hasBody',
      'sysx:sourceTail',
      'ownedMember',
      'ownedMembership',
      'ownedRelationship',
      'ownedFeature',
      'ownedFeatureMembership',
      'ownedElement',
      'usage',
      'ownedUsage',
      'ownedAttribute',
      'ownedOccurrence',
      'ownedItem',
      'ownedPart',
      'completedProperties',
      'sysx:completedProperties',
    ];
  return fields;
}

export function changedPayloads(elements, proposed, edit) {
  const previous = idMap(elements),
    current = idMap(proposed);
  const target = declaration(proposed, edit);
  const ownerPath = packageRoot(proposed).declaredName + '::' + edit.owner;
  for (const id of previous.keys())
    assert.ok(current.has(id), 'A persistent element disappeared');
  const payloads = [];
  for (const item of proposed) {
    const old = previous.get(item['@id']);
    if (isDeepStrictEqual(old, item)) continue;
    if (old) {
      const allowed = new Set(allowedFields(item, edit, target, ownerPath));
      for (const field of Object.keys({ ...old, ...item })) {
        if (!isDeepStrictEqual(old[field], item[field]))
          assert.ok(
            allowed.has(field),
            'Unexpected change to ' + item['@type'] + '.' + field,
          );
      }
    }
    payloads.push(item);
  }
  assert.ok(payloads.length, 'Expected an effective change');
  return payloads;
}

export async function prepareStructure(before, text, converter) {
  const edit = structureChange(editableSource(before), text);
  assert.ok(edit, 'Expected exactly one supported structural edit');
  const base = await verifyStructureBase(before, converter);
  const originals = nextOriginals(
    checkedStructure(base.text),
    base.originals,
    checkedStructure(text),
  );
  const expected = await projection(
    text,
    originals,
    before.project,
    base.scoped || edit.kind === 'rename',
    converter,
  );
  const reviewed = await reviewStructure(
    before.elements,
    base.text,
    expected.elements,
    text,
    edit,
  );
  const payloads = changedPayloads(before.elements, expected.elements, edit);
  const element = uuid(declaration(expected.elements, edit)['@id']);
  const description =
    base.packageName +
    ' ' +
    edit.kind +
    ' for ' +
    edit.owner +
    '::' +
    edit.newName;
  return {
    ...edit,
    text,
    element,
    change: commitData(description, payloads),
    expected,
    reviewed,
    originals,
  };
}

// Exercise the real inverse against the projected candidate before issuing
// a ticket. This projection stays local. Only the forward plan is submitted.
export async function verifyReversal(before, plan, converter) {
  const text = editableSource(before);
  const inverse = structureChange(plan.text, text);
  assert.equal(inverse?.kind, plan.kind);
  assert.ok(inverse && inverse.oldName !== null && plan.oldName !== null);
  const { elements, notation } = plan.expected;
  const candidate = {
    ...before,
    editable: plan.text,
    originalNames: plan.originals,
    elements,
    count: elements.length,
    text: notation,
  };
  const reverse = await prepareStructure(candidate, text, converter);
  assert.equal(reverse.element, plan.element);
  verifyRestoredElements(before, reverse.expected.elements, plan.kind);
}

export function verifyRestoredElements(before, restored, kind) {
  const original = structuredClone(before.elements);
  const root = packageRoot(original);
  // A first rename permanently scopes the package to this project, even
  // if the member later regains its original spelling.
  if (kind === 'rename' && !Object.hasOwn(root, 'sysx:projectId'))
    root['sysx:projectId'] = uuid(before.project);
  assert.ok(
    isDeepStrictEqual(idMap(original), idMap(restored)),
    'Unexpected inverse graph',
  );
}

export async function verifyStructureChange(before, plan, after) {
  assert.ok(
    after.project === before.project &&
      after.branch === before.branch &&
      uuid(after.commit) !== before.commit,
    'Expected the same branch at a new commit',
  );
  verifyProjection(after, plan.expected);
  const { importGraph, prepareLibrary, verifyGraph } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using session = importGraph(after.elements, library);
  assert.equal(JSON.parse(session.warnings()).length, 0);
  verifyGraph(plan.reviewed, JSON.parse(session.toCompactJson()));
  return { ...after, editable: plan.text, originalNames: plan.originals };
}
