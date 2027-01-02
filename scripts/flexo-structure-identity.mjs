import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  parseStructure,
  identifier,
} from '../src/lib/workbench/entry/drawing-source.ts';
import { uuid } from './flexo-drawing.mjs';

export function idMap(elements) {
  const ids = elements.map((e) => uuid(e['@id']).toLowerCase());
  assert.equal(new Set(ids).size, elements.length, 'Duplicate element ID');
  return new Map(elements.map((e) => [e['@id'], e]));
}
export function named(elements, type, path) {
  const matches = elements.filter(
    (e) => e['@type'] === type && e.qualifiedName === path,
  );
  assert.equal(matches.length, 1, 'Missing or ambiguous drawing declaration');
  return matches[0];
}

export function packageRoot(elements) {
  const roots = elements.filter((element) => element['@type'] === 'Package');
  assert.equal(roots.length, 1, 'Expected exactly one package');
  const [root] = roots;
  assert.ok(
    typeof root.declaredName === 'string' &&
      identifier.test(root.declaredName) &&
      root.qualifiedName === root.declaredName,
    'Unexpected package identity',
  );
  return root;
}

export function checkedStructure(text) {
  const source = parseStructure(text);
  assert.ok(source, 'Unrecognized drawing structure');
  return source;
}

export function originalSource(text, originalNames) {
  const { parts } = checkedStructure(text);
  assert.ok(
    Array.isArray(originalNames) &&
      originalNames.length === parts.length &&
      originalNames.every(
        (name) => typeof name === 'string' && identifier.test(name),
      ),
    'Unexpected name history',
  );
  // Replace from right to left. Identical lines can occur under different owners.
  for (let i = parts.length - 1; i >= 0; i--) {
    const { name, reference, typeStart, type } = parts[i];
    const end = typeStart - (reference.length - type.length) - 3;
    assert.equal(text.slice(end - name.length, end), name);
    text =
      text.slice(0, end - name.length) + originalNames[i] + text.slice(end);
  }
  checkedStructure(text);
  return text;
}

export function nextOriginals(source, originalNames, next) {
  assert.equal(originalNames.length, source.parts.length);
  const owners = new Map();
  for (const [i, part] of source.parts.entries()) {
    if (!owners.has(part.owner)) owners.set(part.owner, []);
    owners.get(part.owner).push(originalNames[i]);
  }
  return next.parts.map((part) => owners.get(part.owner)?.shift() ?? part.name);
}

export function elementCount(structure) {
  return (
    // The package and root definition account for five elements.
    5 +
    2 * structure.types.length +
    5 * structure.parts.length +
    6 * structure.attributes.length
  );
}

function membership(map, part, name) {
  const record = map.get(uuid(part.owningRelationship?.['@id']));
  assert.equal(record?.['@type'], 'FeatureMembership');
  assert.equal(record.memberName, name);
  assert.equal(record.ownedMemberName, name);
  assert.deepEqual(record.ownedRelatedElement, [{ '@id': part['@id'] }]);
  return record;
}

function replayPart(part, map, member, original, ownerPath) {
  const { name, reference } = member;

  const record = membership(map, part, original);
  const line = '        part ' + original + ' : ' + reference + ';\n';
  assert.equal(part.name, original);
  assert.equal(part.declaredName, original);
  assert.equal(part['sysx:sourceText'], line);
  assert.equal(part['sysx:sourceEndColumn'], line.length);
  if (name !== original) {
    part.name = part.declaredName = name;
    part.qualifiedName = ownerPath + '::' + name;
    part['sysx:sourceText'] =
      '        part ' + name + ' : ' + reference + ';\n';
    part['sysx:sourceEndColumn'] = part['sysx:sourceText'].length;
    record.memberName = record.ownedMemberName = name;
  }
  return part;
}

function reference(element) {
  return { '@id': uuid(element['@id']) };
}

function verifyMember(elements, map, ownerPath, part) {
  const target = named(elements, 'PartDefinition', ownerPath);
  const record = membership(map, part, part.name);
  assert.deepEqual(record.owningRelatedElement, reference(target));
  assert.deepEqual(
    target.ownedRelationship[part['sysx:memberIndex']],
    reference(record),
  );
}

function verifyTyping(elements, map, usage, typePath) {
  const definition = reference(named(elements, 'PartDefinition', typePath));
  const typing = map.get(usage.ownedRelationship[0]?.['@id']);
  assert.equal(typing?.['@type'], 'FeatureTyping');
  const part = reference(usage);
  for (const field of [
    'type',
    'definition',
    'occurrenceDefinition',
    'itemDefinition',
    'partDefinition',
  ])
    assert.deepEqual(usage[field], [definition]);
  for (const field of ['type', 'general'])
    assert.deepEqual(typing[field], definition);
  for (const field of ['typedFeature', 'specific', 'owningRelatedElement'])
    assert.deepEqual(typing[field], part);
  assert.deepEqual(typing.source, [part]);
  assert.deepEqual(typing.target, [definition]);
  assert.deepEqual(typing.relatedElement, [part, definition]);
}

function verifyAttribute(elements, map, attribute, ownerPath) {
  const { name, value } = attribute;
  const usage = named(elements, 'AttributeUsage', ownerPath + '::' + name);
  verifyMember(elements, map, ownerPath, usage);
  const relationship = map.get(usage.ownedRelationship[0]?.['@id']);
  const literal = map.get(usage.value?.['@id']);
  assert.equal(relationship?.['@type'], 'FeatureValue');
  assert.deepEqual(relationship.owningRelatedElement, reference(usage));
  assert.deepEqual(relationship.ownedRelatedElement, [reference(literal)]);
  assert.deepEqual(relationship.value, reference(literal));
  assert.deepEqual(literal.owningRelationship, reference(relationship));
  assert.equal(literal['@type'], 'LiteralInteger');
  assert.equal(literal.value, Number(value));
  assert.equal(literal['sysx:sourceText'], value);
  assert.equal(
    usage['sysx:sourceText'],
    '        attribute ' + name + ' = ' + value + ';\n',
  );
}

// Use the original local names to reproduce the converter's stable UUIDs,
// including anonymous memberships. The human-facing source retains the names
// and short/qualified type references selected in the editor.
export async function projection(text, originals, project, scoped, converter) {
  const structure = checkedStructure(text);
  const original = originalSource(text, originals);
  const elements = structuredClone(await converter.compile(original));
  assert.equal(elements.length, elementCount(structure));
  const map = idMap(elements);
  const root = packageRoot(elements);
  assert.equal(root.declaredName, structure.packageName, 'Unexpected package');
  const prefix = structure.packageName + '::';
  for (const name of [structure.owners[0], ...structure.types])
    named(elements, 'PartDefinition', prefix + name);
  assert.ok(!('sysx:projectId' in root));
  const lines = text.split('\n');
  const usages = structure.parts.map(({ owner }, i) =>
    named(elements, 'PartUsage', prefix + owner + '::' + originals[i]),
  );
  for (const [index, member] of structure.parts.entries()) {
    const ownerPath = prefix + member.owner;
    const usage = replayPart(
      usages[index],
      map,
      member,
      originals[index],
      ownerPath,
    );
    verifyMember(elements, map, ownerPath, usage);
    verifyTyping(elements, map, usage, prefix + member.type);
    const line = usage['sysx:sourceLine'] - 1;
    assert.equal(lines[line] + '\n', usage['sysx:sourceText']);
    // Native conversion preserves type spelling on unchanged declarations.
    // Identity-annotated renames are regenerated with the short type.
    const type =
      converter.preserveQualification && member.name === originals[index]
        ? member.reference
        : member.type;
    lines[line] = '        part ' + member.name + ' : ' + type;
    if (member.name === originals[index]) lines[line] += ';';
    else {
      assert.ok(scoped, 'Renamed members require a project scope');
      lines[line] +=
        ' {\n            @IdentityMetadata::ElementId { id = "' +
        uuid(usage['@id']) +
        '"; }\n        }';
    }
  }
  for (const attribute of structure.attributes)
    verifyAttribute(elements, map, attribute, prefix + attribute.owner);
  if (scoped) {
    root['sysx:projectId'] = uuid(project);
    lines.splice(
      1,
      0,
      '    @IdentityMetadata::ProjectRef { projectId = "' + project + '"; }',
    );
  }
  const notation = lines.join('\n');
  assert.ok(
    (await converter.print(elements)) === notation,
    'Unexpected regenerated notation',
  );
  return { elements, notation };
}

export function verifyProjection(snapshot, expected) {
  assert.ok(
    snapshot.text === expected.notation &&
      snapshot.count === expected.elements.length &&
      Number.isInteger(snapshot.pages) &&
      snapshot.pages >= 1 &&
      snapshot.pages <= snapshot.count &&
      isDeepStrictEqual(idMap(snapshot.elements), idMap(expected.elements)),
    'The complete Flexo projection does not match the reviewed drawing',
  );
}
