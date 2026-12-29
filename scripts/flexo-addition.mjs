import { retypePlan, reviewType } from './flexo-retype.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  commitData,
  drawingChange,
  drawingRoot,
  expectedNotation,
  partNames,
  plainDrawing,
  uuid,
} from './flexo-drawing.mjs';
import {
  checkBase,
  checkSnapshot,
  prepareRename,
  verifyRename,
} from './flexo-rename.mjs';

function byId(elements) {
  const map = new Map(elements.map((e) => [uuid(e['@id']), e]));
  assert.equal(
    new Set([...map.keys()].map((id) => id.toLowerCase())).size,
    elements.length,
    'Duplicate drawing identity',
  );
  return map;
}

function apply(elements, payloads) {
  const map = byId(elements);
  for (const payload of payloads) map.set(uuid(payload['@id']), payload);
  return [...map.values()];
}

// The converter derives UUIDs from original qualified names. Reproduce the
// verified renames in memory rather than adopting the IDs of a reparse.
function replayNames(elements, original, names, before) {
  const payloads = [];
  for (const [i, name] of names.entries()) {
    if (original[i] === name) continue;
    const { change } = drawingChange(
      { elements, project: before.project },
      original,
      original.with(i, name),
    );
    payloads.push(...change.change.map((row) => row.payload));
  }
  if (drawingRoot(before.elements)['sysx:projectId']) {
    payloads.push({
      ...drawingRoot(elements),
      'sysx:projectId': before.project,
    });
  }
  return apply(elements, payloads);
}

function addedSubtree(old, proposed, newName) {
  const added = [...proposed.values()].filter((e) => !old.has(e['@id']));
  const types = [
    'FeatureMembership',
    'FeatureTyping',
    'Multiplicity',
    'OwningMembership',
    'PartUsage',
  ];
  assert.deepEqual(
    added.map((e) => e['@type']).sort(),
    types,
    'Unexpected new drawing elements',
  );
  const find = (type) => added.find((e) => e['@type'] === type);
  const part = find('PartUsage'),
    membership = find('FeatureMembership');
  const typing = find('FeatureTyping'),
    owner = find('OwningMembership');
  const partDefinition = old.get(typing.type?.['@id']);
  const canvas = old.get(membership.owningRelatedElement?.['@id']);
  assert.equal(partDefinition?.['@type'], 'PartDefinition');
  assert.ok(
    ['Drawing::Dot', 'Drawing::Ring'].includes(partDefinition.qualifiedName),
    'Unexpected part definition',
  );
  assert.equal(canvas?.['@type'], 'PartDefinition');
  assert.equal(canvas.qualifiedName, 'Drawing::Canvas');
  const usage = { '@id': part['@id'] };
  const definition = { '@id': partDefinition['@id'] };
  assert.equal(part.qualifiedName, 'Drawing::Canvas::' + newName);
  assert.deepEqual(part.owningRelationship, { '@id': membership['@id'] });
  assert.deepEqual(membership.ownedRelatedElement, [usage]);
  assert.deepEqual(owner.owningRelatedElement, usage);
  assert.deepEqual(owner.ownedRelatedElement, [
    { '@id': find('Multiplicity')['@id'] },
  ]);
  assert.deepEqual(typing.typedFeature, usage);
  assert.deepEqual(typing.type, definition);
  assert.deepEqual(typing.general, definition);
  assert.deepEqual(typing.target, [definition]);
  assert.deepEqual(typing.relatedElement, [usage, definition]);
  assert.deepEqual(typing.source, [usage]);
  assert.deepEqual(typing.specific, usage);
  return {
    added,
    part,
    membership,
    canvas,
    type: partDefinition.qualifiedName.slice('Drawing::'.length),
  };
}

function extendCanvas({ canvas, part, membership }, position) {
  const result = { ...canvas };
  result['sysx:sourceEndLine']++;
  for (const key of [
    'ownedMembership',
    'ownedRelationship',
    'ownedFeatureMembership',
  ]) {
    assert.equal(result[key].length, position);
    result[key] = [...canvas[key], { '@id': membership['@id'] }];
  }
  for (const key of [
    'ownedMember',
    'ownedFeature',
    'ownedElement',
    'usage',
    'ownedUsage',
    'ownedOccurrence',
    'ownedItem',
    'ownedPart',
  ]) {
    assert.ok(result[key].length >= position);
    result[key] = canvas[key].toSpliced(position, 0, { '@id': part['@id'] });
  }
  return result;
}

export function additionPlan(before, proposed, newName, position) {
  const old = byId(before.elements);
  const candidate = byId(proposed);
  const subtree = addedSubtree(old, candidate, newName);
  const canvas = extendCanvas(subtree, position);
  const root = structuredClone(drawingRoot(before.elements));
  root['sysx:sourceEndLine']++;
  const payloads = [root, canvas, ...subtree.added];
  assert.ok(
    isDeepStrictEqual(byId(apply(before.elements, payloads)), candidate),
    'Unexpected full graph difference',
  );
  return {
    element: subtree.part['@id'],
    oldName: null,
    oldType: null,
    newType: subtree.type,
    newName,
    change: commitData('Add ' + newName + ' to Canvas', payloads),
  };
}

async function reviewAddition(before, base, proposed, text) {
  const { importGraph, fromText, prepareLibrary, reconcile, verifyGraph } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using imported = importGraph(before.elements, library);
  using source = fromText(base.text, library);
  const previous = reconcile(imported, source);
  const operation = JSON.stringify([
    {
      op: 'insertMember',
      owner: 'Drawing::Canvas',
      text: text.split('\n')[4 + base.names.length].trim(),
    },
  ]);
  const check = JSON.parse(source.checkEdit(operation));
  assert.ok(
    check.wouldCommit &&
      !check.findings.length &&
      !JSON.parse(source.edit(operation)).findings.length,
    'Toolkit rejected addition',
  );
  assert.ok(
    JSON.parse(source.units())[0].text === text,
    'Unexpected insertion source',
  );
  using candidate = importGraph(proposed, library);
  using reopened = fromText(text, library);
  const elements = reconcile(candidate, reopened);
  verifyGraph(elements, reconcile(candidate, source));
  additionCompact(previous, elements);
  return { elements };
}

function additionCompact(previous, expected) {
  const after = byId(expected);
  assert.equal(expected.length, previous.length + 5);
  for (const element of previous) {
    const next = after.get(element['@id']);
    if (
      element['@type'] === 'PartDefinition' &&
      element.declaredName === 'Canvas'
    ) {
      assert.equal(
        next.ownedRelationship.length,
        element.ownedRelationship.length + 1,
      );
      assert.ok(
        isDeepStrictEqual(
          { ...next, ownedRelationship: next.ownedRelationship.slice(0, -1) },
          element,
        ),
        'Unexpected compact owner change',
      );
    } else
      assert.ok(
        isDeepStrictEqual(next, element),
        'Unexpected compact graph change',
      );
  }
}

export async function verifyConversion(before, converter) {
  const base = checkBase(before);
  const current = await converter.compile(
    plainDrawing(base.original, base.text),
  );
  assert.ok(
    isDeepStrictEqual(
      byId(replayNames(current, base.original, base.names, before)),
      byId(before.elements),
    ),
    'Conversion differs from Flexo',
  );
}

async function append(before, base, text, names, converter) {
  assert.ok(
    converter &&
      names.length === base.names.length + 1 &&
      plainDrawing(base.names, text) === base.text &&
      base.names.every((v, i) => names[i] === v),
    'Only one trailing part can be added',
  );
  const newName = names.at(-1);
  assert.ok(
    !base.original.includes(newName),
    'That name already has a persistent ID',
  );
  const originalNames = [...base.original, newName];
  await verifyConversion(before, converter);
  const compiled = await converter.compile(plainDrawing(originalNames, text));
  const proposed = replayNames(compiled, originalNames, names, before);
  const plan = additionPlan(before, proposed, newName, base.names.length);
  const reviewed = await reviewAddition(before, base, proposed, text);
  return { ...plan, text, reviewed };
}

async function retype(before, base, text, converter) {
  assert.ok(converter, 'Type changes need a verified converter');
  const plan = retypePlan(before, base.text, text);
  await verifyConversion(before, converter);
  const compiled = await converter.compile(plainDrawing(base.original, text));
  const proposed = replayNames(compiled, base.original, base.names, before);
  const expected = apply(
    before.elements,
    plan.change.change.map((row) => row.payload),
  );
  assert.ok(
    isDeepStrictEqual(byId(expected), byId(proposed)),
    'Unexpected type change in the full model',
  );
  const reviewed = await reviewType(before, base.text, text, proposed, plan);
  return { ...plan, text, reviewed };
}

export async function prepareChange(before, text, converter) {
  const base = checkBase(before);
  const names = partNames(text);
  const adding = names.length > base.names.length;
  const plan = adding
    ? await append(before, base, text, names, converter)
    : isDeepStrictEqual(names, base.names)
      ? await retype(before, base, text, converter)
      : await prepareRename(before, text);
  if (converter) {
    const proposed = apply(
      before.elements,
      plan.change.change.map((row) => row.payload),
    );
    const originals = adding ? [...base.original, plan.newName] : base.original;
    const notation = expectedNotation(
      proposed,
      before.project,
      names,
      originals,
      text,
    );
    assert.ok(
      (await converter.print(proposed)) === notation,
      'OpenSysML could not reproduce this drawing',
    );
  }
  return plan;
}

export async function verifyChange(before, plan, after) {
  const adding = plan.oldName === null;
  if (!adding && plan.oldName !== plan.newName)
    return verifyRename(before, plan, after);
  const base = checkBase(before);
  const names = partNames(plan.text);
  checkSnapshot(after, names);
  assert.ok(
    after.project === before.project &&
      after.branch === before.branch &&
      after.commit !== before.commit,
    'Expected a new commit on the same project and branch',
  );
  assert.deepEqual(names, adding ? [...base.names, plan.newName] : base.names);
  const proposed = apply(
    before.elements,
    plan.change.change.map((row) => row.payload),
  );
  const expected = adding
    ? additionPlan(before, proposed, plan.newName, base.names.length)
    : retypePlan(before, base.text, plan.text);
  const { text, reviewed, ...details } = plan;
  assert.ok(isDeepStrictEqual(expected, details), 'Unexpected change plan');
  assert.ok(
    isDeepStrictEqual(byId(after.elements), byId(proposed)),
    'Read-back differs from the intended full graph',
  );
  const next = {
    ...after,
    editable: text,
    originalNames: adding ? [...base.original, plan.newName] : base.original,
  };
  checkBase(next);
  const { importGraph, prepareLibrary, verifyGraph } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using session = importGraph(after.elements, library);
  assert.equal(JSON.parse(session.warnings()).length, 0);
  verifyGraph(reviewed.elements, JSON.parse(session.toCompactJson()));
  return next;
}
