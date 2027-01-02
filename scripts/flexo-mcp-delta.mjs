import { isDeepStrictEqual } from 'node:util';

function declarationKind(kind) {
  if (kind === 'definition') return 'definition';
  if (kind === 'attribute' || kind === 'value') return 'attribute';
  if (['addition', 'rename', 'retype'].includes(kind)) return 'part';
  throw new Error();
}

function state(kind, name, field) {
  if (name === null) return null;
  if (kind === 'definition') return { name };
  if (kind === 'attribute') return { name, value: field };
  return { name, type: field };
}

// Only consume chronological summaries of verified single edits. The source
// replay proves name uniqueness, but cannot prove continuity of UUIDs.
export function netChanges(changes) {
  const elements = new Map(),
    names = new Map();
  for (const step of changes) {
    const { element, owner, oldName, newName, oldType, newType } = step;
    const id = element.toLowerCase();
    const kind = declarationKind(step.kind);
    const previous = elements.get(id);
    const start = state(kind, oldName, oldType);
    if (
      previous &&
      (previous.owner !== owner ||
        previous.kind !== kind ||
        !isDeepStrictEqual(previous.after, start))
    )
      throw new Error();

    // A rename frees its old name for a different declaration. Parts and
    // attributes share a namespace within each definition.
    if (start) {
      const key = owner + '::' + oldName;
      if (names.has(key) && names.get(key) !== id) throw new Error();
      names.delete(key);
    }
    names.set(owner + '::' + newName, id);

    const before = previous ? previous.before : start;
    const after = state(kind, newName, newType);
    elements.set(id, {
      element: previous?.element ?? element,
      kind,
      owner,
      before,
      after,
      status:
        before === null
          ? 'added'
          : isDeepStrictEqual(before, after)
            ? 'restored'
            : 'modified',
      commits: [...(previous?.commits ?? []), step.commit],
    });
  }
  return [...elements.values()];
}
