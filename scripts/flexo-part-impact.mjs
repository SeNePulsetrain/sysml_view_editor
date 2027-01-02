// Local detail scope: named part definitions and usages in the materialized
// source graph. The pinned OpenSysML host resolves the qualified identities.
// Imports alone are not usages, and inherited members are not declarations.
import { isDeepStrictEqual } from 'node:util';
import { isDeclaredMemberId } from '../src/lib/engines/opensysml/declarations.ts';

const isPart = (kind) => kind === 'partDef' || kind === 'partUsage';
const key = (kind, name) => kind + ':' + name;

// Only compare explicit structure reported by GetSymbol. In particular its
// attributes array also contains inherited values. Those should propagate
// through the resolved typing edge, not look like edits to every consumer.
export function recordPart(parts, symbol) {
  if (!isPart(symbol.kind)) return;
  const children = new Set(symbol.childIds);
  const own = (symbol.members ?? []).filter(
    (item) =>
      !item.inherited &&
      children.has(item.id) &&
      isDeclaredMemberId(item.id, symbol.id) &&
      item.name,
  );
  const attributes = new Set(
    own
      .filter((item) => item.kind === 'attributeUsage')
      .map((item) => item.name),
  );
  const links = symbol.specializations ?? [];
  const targets = new Set(
    links
      .filter((item) => isPart(item.targetKind) && item.targetId)
      .map((item) => key(item.targetKind, item.targetId)),
  );
  for (const item of own) {
    if (item.kind === 'partUsage') targets.add(key(item.kind, item.id));
  }
  parts.set(key(symbol.kind, symbol.id), {
    name: symbol.id,
    kind: symbol.kind,
    targets,
    declaration: {
      metadata: symbol.metadata,
      multiplicity: symbol.multiplicity,
      composite: symbol.isComposite,
      reference: symbol.isReference,
      individual: symbol.isIndividual,
      end: symbol.isEnd,
      specializations: links.map(({ kind, declared }) => ({ kind, declared })),
      members: own.map(({ kind, id }) => key(kind, id)).sort(),
      attributes: (symbol.attributes ?? []).filter((item) =>
        attributes.has(item.name),
      ),
    },
  });
}

function direct(before, after) {
  if (!before) return 'added';
  if (!after) return 'removed';
  if (!isDeepStrictEqual(before.declaration, after.declaration))
    return 'changed';
  if (!isDeepStrictEqual(before.targets, after.targets)) return 'affected';
  return null;
}

function dependencies(parts, consumers) {
  for (const [id, part] of parts) {
    for (const target of part.targets) {
      if (!parts.has(target)) continue;
      if (!consumers.has(target)) consumers.set(target, new Set());
      consumers.get(target).add(id);
    }
  }
}

export function compareParts(before, after) {
  const consumers = new Map();
  dependencies(before, consumers);
  dependencies(after, consumers);
  const statuses = new Map();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const status = direct(before.get(id), after.get(id));
    if (status) statuses.set(id, status);
  }
  // Map iteration includes additions. Visit each consumer once, including
  // cycles, preserving stronger evidence from its own declaration.
  for (const id of statuses.keys()) {
    for (const consumer of consumers.get(id) ?? []) {
      if (!statuses.has(consumer)) statuses.set(consumer, 'affected');
    }
  }
  const types = [],
    usages = [];
  for (const id of [...statuses.keys()].sort()) {
    const { name, kind } = after.get(id) ?? before.get(id);
    const list = kind === 'partDef' ? types : usages;
    list.push({ name, status: statuses.get(id) });
  }
  return { types, usages };
}
