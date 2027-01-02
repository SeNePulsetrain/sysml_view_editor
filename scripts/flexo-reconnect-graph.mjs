// A deliberately closed synthetic fixture. Only the second end of one
// existing named connection can move. Both projections must round-trip.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { uuid } from './flexo-drawing.mjs';
import { idMap, named } from './flexo-structure-identity.mjs';
import { identifier } from '../src/lib/workbench/entry/drawing-source.ts';

export function wiringNames(names) {
  assert.ok(
    Array.isArray(names) &&
      names.length === 7 &&
      new Set(names).size === 7 &&
      Array.from(names).every(
        (value) => typeof value === 'string' && identifier.test(value),
      ),
    'Supply seven distinct simple identifiers.',
  );
  const [packageName, owner, type, name, source, original, replacement] = names;
  return Object.freeze({
    packageName,
    owner,
    type,
    name,
    source,
    original,
    replacement,
  });
}

function line({ name, source }, target) {
  return `        connection ${name} connect ${source} to ${target};\n`;
}

function notation(names, target) {
  const { packageName, owner, type, source, original, replacement } = names;
  return `package ${packageName} {
    part def ${owner} {
        part ${source} : ${type};
        part ${original} : ${type};
        part ${replacement} : ${type};
${line(names, target)}    }
    part def ${type};
}
`;
}

const ref = (id) => ({ '@id': uuid(id) });
function checkedEnd(map, connection, index, target) {
  const end = map.get(connection.connectorEnd[index]['@id']);
  assert.equal(end['@type'], 'ReferenceUsage');
  const links = end.ownedRelationship
    .map((link) => map.get(link['@id']))
    .filter((e) => e['@type'] === 'ReferenceSubsetting');
  assert.equal(links.length, 1);
  const [link] = links;
  assert.deepEqual(link.subsettingFeature, ref(end['@id']));
  assert.deepEqual(link.owningRelatedElement, ref(end['@id']));
  assert.deepEqual(link.referencedFeature, target);
  return { end, link };
}

// Predict the complete API delta independently, including derived mirrors.
// Comparing only the compact export would miss changes to unrelated fields.
export function checkReconnect(before, after, names) {
  const prefix = names.packageName + '::' + names.owner + '::';
  const part = (name) => ref(named(before, 'PartUsage', prefix + name)['@id']);
  const items = structuredClone(before);
  const map = idMap(items);
  const connection = named(items, 'ConnectionUsage', prefix + names.name);
  const left = part(names.source),
    right = part(names.original),
    spare = part(names.replacement);
  assert.equal(connection.connectorEnd.length, 2);
  checkedEnd(map, connection, 0, left);
  const { end, link } = checkedEnd(map, connection, 1, right);
  assert.deepEqual(connection.source, [left]);
  assert.deepEqual(connection.target, [right]);
  assert.equal(end['sysx:sourceText'], names.original);
  assert.equal(connection['sysx:sourceText'], line(names, names.original));
  Object.assign(connection, {
    target: [spare],
    targetFeature: [spare],
    relatedElement: [left, spare],
    relatedFeature: [left, spare],
    'sysx:sourceText': line(names, names.replacement),
    'sysx:sourceEndColumn': line(names, names.replacement).length,
  });
  end['sysx:sourceText'] = names.replacement;
  Object.assign(link, {
    general: spare,
    target: [spare],
    referencedFeature: spare,
    relatedElement: [ref(end['@id']), spare],
    subsettedFeature: spare,
  });
  assert.ok(isDeepStrictEqual(map, idMap(after)), 'Unexpected API delta');
  return {
    element: connection['@id'],
    end: end['@id'],
    link: link['@id'],
    right,
    spare,
  };
}

export async function wiringPair(converter, inputs) {
  const names = wiringNames(inputs);
  const { prepareLibrary, fromText, importGraph, reconcile } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  async function projection(notation) {
    const elements = await converter.compile(notation);
    assert.equal(elements.length, 34);
    assert.equal(await converter.print(elements), notation);
    using graph = importGraph(elements, library);
    using source = fromText(notation, library);
    assert.deepEqual(JSON.parse(source.check()), []);
    const compact = idMap(reconcile(graph, source));
    return { snapshot: { elements, notation }, compact };
  }
  const before = await projection(notation(names, names.original));
  const after = await projection(notation(names, names.replacement));
  const { element, end, link, right, spare } = checkReconnect(
    before.snapshot.elements,
    after.snapshot.elements,
    names,
  );
  const edge = before.compact.get(link);
  assert.equal(edge['@type'], 'ReferenceSubsetting');
  assert.deepEqual(edge.subsettingFeature, ref(end));
  assert.deepEqual(edge.referencedFeature, right);
  edge.referencedFeature = spare;
  assert.ok(
    isDeepStrictEqual(before.compact, after.compact),
    'Unexpected semantic delta',
  );
  return {
    names,
    original: before.snapshot,
    replacement: after.snapshot,
    element,
    changed: [element, end, link],
  };
}
