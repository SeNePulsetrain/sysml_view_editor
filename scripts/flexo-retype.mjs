import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { commitData, partNames, readPart, uuid } from './flexo-drawing.mjs';

function definition(elements, name) {
  const matches = elements.filter(
    (e) =>
      e['@type'] === 'PartDefinition' && e.qualifiedName === 'Drawing::' + name,
  );
  assert.equal(matches.length, 1, 'Expected one part definition');
  return { '@id': uuid(matches[0]['@id']) };
}

function retypedUsage(current, oldType, newType, line) {
  const part = structuredClone(current);
  for (const key of [
    'type',
    'definition',
    'occurrenceDefinition',
    'itemDefinition',
    'partDefinition',
  ]) {
    assert.deepEqual(part[key], [oldType], 'Unexpected part typing mirror');
    part[key] = [newType];
  }
  part['sysx:sourceText'] = line;
  part['sysx:sourceEndColumn'] = line.length;
  return part;
}

function retypedRelationship(elements, id, from, to) {
  const owner = { '@id': id };
  const matches = elements.filter(
    (e) => e['@type'] === 'FeatureTyping' && e.typedFeature?.['@id'] === id,
  );
  assert.equal(matches.length, 1, 'Expected one typing');
  const edge = structuredClone(matches[0]);
  assert.deepEqual(edge.type, from);
  assert.deepEqual(edge.general, from);
  assert.deepEqual(edge.target, [from]);
  assert.deepEqual(edge.relatedElement, [owner, from]);
  edge.type = to;
  edge.general = to;
  edge.target = [to];
  edge.relatedElement = [owner, to];
  return edge;
}

export function retypePlan(before, source, text) {
  const names = partNames(source);
  assert.deepEqual(
    partNames(text),
    names,
    'A type change cannot rename a part',
  );
  const next = text.split('\n');
  const changed = source
    .split('\n')
    .flatMap((line, i) => (line === next[i] ? [] : [i]));
  assert.equal(changed.length, 1, 'Only one type change is supported');
  const index = changed[0];
  const previous = readPart(source.split('\n')[index]);
  const updated = readPart(next[index]);
  const { name, type: oldType } = previous;
  const newType = updated.type;
  assert.notEqual(oldType, newType, 'The selected part type did not change');
  const { elements } = before;
  const from = definition(elements, oldType),
    to = definition(elements, newType);
  const parts = elements.filter(
    (e) =>
      e['@type'] === 'PartUsage' &&
      e.qualifiedName === 'Drawing::Canvas::' + name,
  );
  assert.equal(parts.length, 1, 'Unexpected part usage');
  const element = uuid(parts[0]['@id']);
  const part = retypedUsage(parts[0], from, to, next[index] + '\n');
  const edge = retypedRelationship(elements, element, from, to);
  return {
    element,
    oldName: name,
    newName: name,
    oldType,
    newType,
    change: commitData(
      'Change ' + name + ' from ' + oldType + ' to ' + newType,
      [part, edge],
    ),
  };
}

export async function reviewType(before, source, text, proposed, plan) {
  const { prepareLibrary, importGraph, fromText, reconcile, verifyGraph } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using imported = importGraph(before.elements, library);
  using current = fromText(source, library);
  const expected = reconcile(imported, current);
  const edge = plan.change.change[1].payload;
  const item = expected.find((e) => e['@id'] === edge['@id']);
  assert.ok(
    item?.['@type'] === 'FeatureTyping' &&
      item.typedFeature?.['@id'] === plan.element,
    'Missing compact typing',
  );
  assert.ok(
    isDeepStrictEqual(item.type, definition(before.elements, plan.oldType)),
    'Unexpected compact type',
  );
  item.type = edge.type;
  using candidate = importGraph(proposed, library);
  using applied = fromText(text, library);
  const elements = reconcile(candidate, applied);
  verifyGraph(expected, elements);
  return { elements };
}
