// A named binary connection between local part usages. The import gateway
// cannot persist the anonymous end references yet, so never issue a ticket.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  identifier,
  parseStructure,
} from '../src/lib/workbench/entry/drawing-source.ts';
import { LabError, requireLab, stale } from './flexo-mcp-gateway.mjs';

function insert(text, { owner, name, from, to }) {
  const model = parseStructure(text);
  const local = (part) =>
    model?.parts.some((item) => item.owner === owner && item.name === part);
  requireLab(
    [owner, name, from, to].every(
      (v) => typeof v === 'string' && identifier.test(v),
    ) &&
      from !== to &&
      local(from) &&
      local(to) &&
      name !== model.packageName &&
      !model.owners.includes(name) &&
      ![...model.parts, ...model.attributes].some(
        (item) => item.owner === owner && item.name === name,
      ),
    'Choose two distinct direct parts under one owner and a fresh connection name.',
  );
  const first = text.indexOf('    part def ' + owner + ' {\n');
  const end = text.indexOf('\n    }', first);
  requireLab(
    first >= 0 && end > first,
    'Could not verify the connection owner.',
  );
  return (
    text.slice(0, end) +
    '\n        connection ' +
    name +
    ' connect ' +
    from +
    ' to ' +
    to +
    ';' +
    text.slice(end)
  );
}

function child(graph, owner, kind, name) {
  const matches = [...graph.values()].filter((item) => {
    if (item['@type'] !== kind || item.declaredName !== name) return false;
    const membership = graph.get(item.owningRelationship?.['@id']);
    return (
      membership?.['@type'] === 'FeatureMembership' &&
      membership.owningRelatedElement?.['@id'] === owner['@id']
    );
  });
  assert.equal(matches.length, 1);
  return matches[0];
}

function endpoint(graph, connection, link) {
  const membership = graph.get(link['@id']);
  assert.equal(membership['@type'], 'EndFeatureMembership');
  assert.equal(membership.owningRelatedElement['@id'], connection['@id']);
  assert.equal(membership.ownedRelatedElement.length, 1);
  const end = graph.get(membership.ownedRelatedElement[0]['@id']);
  assert.equal(end['@type'], 'ReferenceUsage');
  assert.equal(end.isEnd, true);
  const references = end.ownedRelationship
    .map((item) => graph.get(item['@id']))
    .filter((item) => item['@type'] === 'ReferenceSubsetting');
  assert.equal(references.length, 1);
  const [reference] = references;
  assert.equal(reference.subsettingFeature['@id'], end['@id']);
  return reference.referencedFeature['@id'];
}

async function verify(text, { owner, name, from, to }) {
  const { prepareLibrary, fromText, index } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using session = fromText(text, library);
  assert.deepEqual(JSON.parse(session.check()), []);
  const graph = index(JSON.parse(session.toCompactJson()));
  const owners = [...graph.values()].filter(
    (item) => item['@type'] === 'PartDefinition' && item.declaredName === owner,
  );
  assert.equal(owners.length, 1);
  const connection = child(graph, owners[0], 'ConnectionUsage', name);
  assert.deepEqual(
    connection.ownedRelationship.map((link) =>
      endpoint(graph, connection, link),
    ),
    [from, to].map((part) => child(graph, owners[0], 'PartUsage', part)['@id']),
  );
}

export async function previewConnection(client, head, request, signal) {
  requireLab(head.commit === request.base, stale);
  const after = insert(head.text, request);
  signal.throwIfAborted();
  try {
    await verify(after, request);
  } catch {
    throw new LabError(
      'Could not verify the connection and both endpoints with Toolkit.',
    );
  }
  signal.throwIfAborted();
  requireLab(isDeepStrictEqual(await client.read(signal), head), stale);
  return {
    project: head.project,
    branch: head.branch,
    ...request,
    before: head.text,
    after,
    previewOnly: true,
  };
}
