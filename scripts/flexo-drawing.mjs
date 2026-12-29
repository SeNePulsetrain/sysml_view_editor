import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export function uuid(value) {
  assert.ok(
    typeof value === 'string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value),
    'Expected UUID',
  );
  return value;
}

const start =
  'package Drawing {\n    part def Dot;\n    part def Ring;\n    part def Canvas {\n';
const end = '    }\n}\n';
const declaration = (name, type = 'Dot') =>
  '        part ' + name + ' : ' + type + ';\n';
export function readPart(line) {
  const match =
    /^        part ([a-zA-Z_][a-zA-Z_0-9]{0,63}) : ((?:Drawing::)?(Dot|Ring));$/.exec(
      line,
    );
  assert.ok(match, 'Unexpected drawing source');
  return { name: match[1], spelling: match[2], type: match[3] };
}

export function plainDrawing(names, spelling = '') {
  const lines = spelling ? spelling.split('\n') : null;
  return (
    start +
    names
      .map((name, i) =>
        declaration(name, lines ? readPart(lines[i + 4]).spelling : 'Dot'),
      )
      .join('') +
    end
  );
}

// The gateway accepts only complete declarations in the disposable Canvas.
export function partNames(text) {
  assert.ok(
    typeof text === 'string' && text.startsWith(start) && text.endsWith(end),
    'Unexpected drawing source',
  );
  const names = text
    .split('\n')
    .slice(4, -3)
    .map((line) => readPart(line).name);
  assert.ok(
    names.length >= 2 &&
      names.length <= 12 &&
      new Set(names).size === names.length &&
      plainDrawing(names, text) === text,
    'Unexpected drawing source',
  );
  return names;
}

function drawingPart(elements, name, position) {
  const parts = elements.filter(
    (e) =>
      e['@type'] === 'PartUsage' &&
      e.qualifiedName === 'Drawing::Canvas::' + name,
  );
  assert.equal(parts.length, 1, 'Expected one drawing part');
  const part = parts[0];
  const reference = readPart(part['sysx:sourceText']?.split('\n')[0]);
  const line = declaration(name, reference.spelling);
  assert.ok(
    part.name === name &&
      part.declaredName === name &&
      part['sysx:sourceText'] === line &&
      part['sysx:sourceLine'] === 5 + position &&
      part['sysx:sourceEndLine'] === 5 + position &&
      part['sysx:memberIndex'] === position &&
      part['sysx:sourceColumn'] === 9 &&
      part['sysx:sourceEndColumn'] === line.length &&
      part['sysx:hasBody'] === false,
    'Unexpected drawing part source',
  );
  return part;
}

export function drawingRoot(elements) {
  const roots = elements.filter(
    (e) => e['@type'] === 'Package' && e.declaredName === 'Drawing',
  );
  assert.equal(roots.length, 1, 'Expected a drawing package');
  return roots[0];
}

// The server emits identity annotations when a name no longer generates its
// original UUID. Keep them out of the editor projection only after exact checks.
export function expectedNotation(
  elements,
  project,
  names,
  originalNames,
  editable = plainDrawing(names),
) {
  assert.equal(names.length, originalNames.length, 'Unexpected identity count');
  const scope = drawingRoot(elements)['sysx:projectId'];
  assert.ok(
    scope === undefined || scope === uuid(project),
    'Unexpected project scope',
  );
  // Generated notation shortens qualified type references. The projection preserves
  // the authored spelling, including source columns, in each server payload.
  let text = editable.replaceAll(' : Drawing::', ' : ');
  if (scope)
    text = text.replace(
      'package Drawing {',
      'package Drawing {\n    @IdentityMetadata::ProjectRef { projectId = "' +
        scope +
        '"; }',
    );
  for (const [position, name] of names.entries()) {
    const part = drawingPart(elements, name, position);
    assert.ok(
      part['sysx:sourceText'] === editable.split('\n')[position + 4] + '\n',
      'Source spelling differs from the payload',
    );
    if (originalNames[position] === name) continue;
    assert.ok(scope, 'Missing project scope');
    const type = readPart(part['sysx:sourceText'].split('\n')[0]).type;
    text = text.replace(
      declaration(name, type),
      '        part ' +
        name +
        ' : ' +
        type +
        ' {\n            @IdentityMetadata::ElementId { id = "' +
        uuid(part['@id']) +
        '"; }\n        }\n',
    );
  }
  return text;
}

export function commitData(description, payloads) {
  return {
    '@type': 'Commit',
    description,
    change: payloads.map((payload) => ({
      '@type': 'DataVersion',
      identity: { '@id': uuid(payload['@id']) },
      payload,
    })),
  };
}

export function drawingChange(before, oldNames, names) {
  const { elements, project } = before;
  const position = oldNames.findIndex((value, i) => value !== names[i]);
  assert.ok(
    position >= 0 &&
      oldNames.length === names.length &&
      oldNames.every((value, i) => i === position || value === names[i]),
    'Only one part rename is supported',
  );
  const oldName = oldNames[position],
    newName = names[position];
  const part = structuredClone(drawingPart(elements, oldName, position));
  const membershipId = uuid(part.owningRelationship?.['@id']);
  const membership = structuredClone(
    elements.find((e) => e['@id'] === membershipId),
  );
  assert.ok(
    membership?.['@type'] === 'FeatureMembership' &&
      membership.ownedRelatedElement?.length === 1 &&
      membership.ownedRelatedElement[0]['@id'] === part['@id'] &&
      membership.memberName === oldName &&
      membership.ownedMemberName === oldName,
    'Unexpected feature membership',
  );
  part.declaredName = newName;
  part.name = newName;
  part.qualifiedName = 'Drawing::Canvas::' + newName;
  const { type, spelling } = readPart(part['sysx:sourceText'].split('\n')[0]);
  part['sysx:sourceText'] = declaration(newName, spelling);
  part['sysx:sourceEndColumn'] = part['sysx:sourceText'].length;
  membership.memberName = newName;
  membership.ownedMemberName = newName;
  const replacements = [part, membership];
  const root = drawingRoot(elements);
  if (!('sysx:projectId' in root))
    replacements.push({ ...root, 'sysx:projectId': uuid(project) });
  return {
    element: uuid(part['@id']),
    oldName,
    newName,
    oldType: type,
    newType: type,
    change: commitData('Rename ' + oldName + ' to ' + newName, replacements),
  };
}

export function verifyReadback(before, change, after) {
  const expected = new Map(before.map((e) => [uuid(e['@id']), e]));
  for (const row of change.change) {
    const id = uuid(row.identity['@id']);
    assert.ok(
      expected.has(id) && row.payload['@id'] === id,
      'Unexpected replacement',
    );
    expected.set(id, row.payload);
  }
  const actual = new Map(after.map((e) => [uuid(e['@id']), e]));
  assert.ok(
    before.length === expected.size &&
      after.length === actual.size &&
      isDeepStrictEqual(expected, actual),
    'Read-back differs from the intended full graph',
  );
}

export function branchVersion(response) {
  assert.equal(
    response.headers.get('flexo-branch-precondition'),
    'if-match',
    'Server does not advertise conditional commits',
  );
  const tag = response.headers.get('etag');
  assert.ok(tag && /^"[a-zA-Z0-9_:-]+"$/.test(tag), 'Expected one strong ETag');
  return tag;
}
