import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { idMap, named, packageRoot } from './flexo-structure-identity.mjs';

const addedTypes = {
  definition: ['OwningMembership', 'PartDefinition'],
  addition: [
    'FeatureMembership',
    'FeatureTyping',
    'Multiplicity',
    'OwningMembership',
    'PartUsage',
  ],
  attribute: [
    'AttributeUsage',
    'FeatureMembership',
    'FeatureValue',
    'LiteralInteger',
    'Multiplicity',
    'OwningMembership',
  ],
};

function additions(previous, current, kind) {
  const added = [...current.values()].filter(
    (item) => !previous.has(item['@id']),
  );
  assert.deepEqual(
    added.map((e) => e['@type']).sort(),
    addedTypes[kind] ?? [],
    'Unexpected new drawing elements',
  );
  return idMap(added);
}

export function declaration(elements, edit) {
  const { kind, owner, newName } = edit;
  const packageName = packageRoot(elements).declaredName;
  if (kind === 'definition') {
    assert.equal(owner, packageName, 'Unexpected definition owner');
    return named(elements, 'PartDefinition', packageName + '::' + newName);
  }
  const type =
    kind === 'attribute' || kind === 'value' ? 'AttributeUsage' : 'PartUsage';
  return named(elements, type, packageName + '::' + owner + '::' + newName);
}

// Every new element must belong to the added subtree. Following only owned
// edges avoids counting a reference to a pre-existing type as ownership.
function verifySubtree(added, member, owner, target) {
  const seen = new Set();
  function follow(link, parent, backlink) {
    const id = link['@id'];
    const node = added.get(id);
    assert.ok(node && !seen.has(id), 'Unexpected new ownership');
    seen.add(id);
    assert.deepEqual(node[backlink], { '@id': parent['@id'] });
    for (const child of node.ownedRelationship ?? [])
      follow(child, node, 'owningRelatedElement');
    for (const child of node.ownedRelatedElement ?? [])
      follow(child, node, 'owningRelationship');
  }
  follow(member, owner, 'owningRelatedElement');
  assert.equal(seen.size, added.size);
  assert.deepEqual(added.get(member['@id']).ownedRelatedElement, [
    { '@id': target['@id'] },
  ]);
}

function verifyAppend(previous, added, target, owner) {
  const member = target.owningRelationship;
  verifySubtree(added, member, owner, target);
  const current = previous.get(owner['@id']);
  // The compact export may omit the empty ownership list on a leaf.
  if (!('ownedRelationship' in current)) {
    assert.equal(current['@type'], 'PartDefinition');
    current.ownedRelationship = [];
  }
  current.ownedRelationship.push(member);
}

function changeType(previous, target, proposed, edit) {
  const links = [...previous.values()].filter(
    (item) =>
      item['@type'] === 'FeatureTyping' &&
      item.typedFeature?.['@id'] === target['@id'],
  );
  assert.equal(links.length, 1);
  const prefix = packageRoot(proposed).declaredName + '::';
  const from = named(proposed, 'PartDefinition', prefix + edit.oldType);
  const to = named(proposed, 'PartDefinition', prefix + edit.newType);
  assert.deepEqual(links[0].type, { '@id': from['@id'] });
  links[0].type = { '@id': to['@id'] };
}

function changeValue(previous, usage, edit) {
  const edge = previous.get(usage.ownedRelationship[0]['@id']);
  assert.equal(edge['@type'], 'FeatureValue');
  assert.deepEqual(edge.owningRelatedElement, { '@id': usage['@id'] });
  const literal = previous.get(edge.ownedRelatedElement[0]['@id']);
  assert.equal(literal['@type'], 'LiteralInteger');
  assert.equal(literal.value, Number(edit.oldType));
  literal.value = Number(edit.newType);
}

// Model the only allowed mutation of the old explicit graph, then compare every
// UUID and relationship with the independently imported candidate.
export function checkMutation(before, after, proposed, edit) {
  const previous = idMap(structuredClone(before)),
    current = idMap(after);
  const added = additions(previous, current, edit.kind);
  const target = declaration(proposed, edit);
  const root = packageRoot(proposed);
  const owner =
    edit.kind === 'definition'
      ? root
      : named(
          proposed,
          'PartDefinition',
          root.declaredName + '::' + edit.owner,
        );
  const usage = current.get(target['@id']);
  assert.equal(usage.declaredName, edit.newName);
  assert.deepEqual(
    current.get(usage.owningRelationship['@id']).owningRelatedElement,
    { '@id': owner['@id'] },
  );
  if (added.size) verifyAppend(previous, added, usage, owner);
  else if (edit.kind === 'rename') {
    const existing = previous.get(target['@id']);
    assert.equal(existing.declaredName, edit.oldName);
    existing.declaredName = edit.newName;
  } else if (edit.kind === 'retype')
    changeType(previous, target, proposed, edit);
  else {
    assert.equal(edit.kind, 'value');
    changeValue(previous, usage, edit);
  }
  assert.ok(
    isDeepStrictEqual(new Map([...previous, ...added]), current),
    'Unexpected compact graph change',
  );
}

export async function reviewStructure(
  before,
  originalText,
  proposed,
  text,
  edit,
) {
  const { importGraph, fromText, prepareLibrary, reconcile } =
    await import('./flexo-identity.mjs');
  function compact(elements, text, library) {
    using graph = importGraph(elements, library);
    using source = fromText(text, library);
    return reconcile(graph, source);
  }

  using library = await prepareLibrary();
  const previous = compact(before, originalText, library);
  const candidate = compact(proposed, text, library);
  checkMutation(previous, candidate, proposed, edit);
  return candidate;
}
