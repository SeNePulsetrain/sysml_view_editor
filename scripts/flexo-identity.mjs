import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import init, {
  PreparedLibrary,
  Session,
} from '../static/vendor/sysml-toolkit/sysmlv2.js';

const assets = new URL('../static/vendor/sysml-toolkit/', import.meta.url);

function libraryAsset(kind) {
  const file = new URL(`stdlib/sysml-library.${kind}.gz`, assets);
  return gunzipSync(readFileSync(file));
}

export function index(elements) {
  assert.ok(
    Array.isArray(elements) && elements.length,
    'Expected a non-empty element array',
  );
  const result = new Map();
  for (const element of elements) {
    const id = element['@id'];
    assert.ok(
      typeof id === 'string' &&
        id &&
        typeof element['@type'] === 'string' &&
        element['@type'],
      'Missing @id or @type',
    );
    assert.ok(!result.has(id), `Duplicate @id: ${id}`);
    result.set(id, element);
  }
  return result;
}

// Compare explicit links on surviving IDs only. Derived fields (such as
// PartUsage.type) need not be materialized in a compact export.
function explicitValue(value) {
  return Array.isArray(value) && !value.length ? null : (value ?? null);
}

export function changedFields(before, after) {
  const changed = new Set();
  for (const [id, element] of before) {
    const other = after.get(id);
    if (!other) continue;
    const fields = [
      '@type',
      'declaredName',
      'ownedRelationship',
      'owningRelationship',
      'owningRelatedElement',
      'ownedRelatedElement',
    ];
    if (element['@type'] === 'PartUsage' && element.isComposite != null)
      fields.push('isComposite');
    if (element['@type'] === 'FeatureTyping')
      fields.push('typedFeature', 'type');
    for (const field of fields) {
      if (
        !isDeepStrictEqual(
          explicitValue(element[field]),
          explicitValue(other[field]),
        )
      )
        changed.add(`${element['@type']}.${field}`);
    }
  }
  return [...changed].sort();
}

export async function prepareLibrary() {
  await init({
    module_or_path: readFileSync(new URL('sysmlv2_bg.wasm', assets)),
  });
  return PreparedLibrary.fromSnapshot(
    libraryAsset('prepared'),
    libraryAsset('json').toString('utf8'),
    libraryAsset('libcache'),
  );
}

export function importGraph(elements, library) {
  return Session.fromInterchangeJsonWithPreparedLibrary(
    JSON.stringify(elements),
    library,
    undefined,
    true,
    JSON.stringify(['generated.sysml']),
  );
}

export function fromText(text, library) {
  return Session.fromSourcesWithPreparedLibrary(
    JSON.stringify([{ name: 'generated.sysml', text }]),
    library,
  );
}

export function verifyGraph(expected, actual) {
  assert.ok(
    isDeepStrictEqual(index(expected), index(actual)),
    'Compact graph differs from the expected checkout',
  );
}

// Each import supplies its own mapping, including anonymous relationships.
// Only rewrite identifier fields. A string literal can also look like a UUID.
export function reconcile(imported, reopened) {
  assert.equal(
    JSON.parse(imported.warnings()).length,
    0,
    'Interchange import reported warnings',
  );
  const pairs = JSON.parse(imported.explicitIds());
  const ids = new Map(pairs);
  assert.equal(ids.size, pairs.length, 'Duplicate source identity');
  const restored = JSON.parse(reopened.toCompactJson(), (key, value) =>
    key === '@id' || key === 'elementId' ? (ids.get(value) ?? value) : value,
  );
  verifyGraph(JSON.parse(imported.toCompactJson()), restored);
  return restored;
}
