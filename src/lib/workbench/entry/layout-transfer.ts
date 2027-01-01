import { checkedLayout, type LayoutRevision } from './shared-view.ts';

type Presentation = NonNullable<LayoutRevision['presentation']>;
type Point = Presentation['positions'][string];
export type LayoutTransfer =
  | { kind: 'independent'; presentation: Presentation }
  | { kind: 'same' }
  | { kind: 'conflict'; symbols: string[] }
  | { kind: 'unsupported' };

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function mergePositions(
  original: Presentation,
  proposed: Presentation,
  current: Presentation,
): LayoutTransfer {
  const ids = Object.keys(current.positions);
  if (
    [original, proposed].some(
      (item) =>
        item.modelHash !== current.modelHash ||
        Object.keys(item.positions).length !== ids.length ||
        ids.some((id) => !Object.hasOwn(item.positions, id)),
    )
  )
    return { kind: 'unsupported' };
  const positions: Record<string, Point> = {};
  const symbols: string[] = [];
  let changed = false;
  for (const id of ids) {
    const base = original.positions[id]!,
      local = proposed.positions[id]!,
      remote = current.positions[id]!;
    if (same(local, base) || same(local, remote)) {
      positions[id] = { ...remote };
    } else if (same(remote, base)) {
      positions[id] = { ...local };
      changed = true;
    } else symbols.push(id);
  }
  if (symbols.length) return { kind: 'conflict', symbols };
  if (!changed) return { kind: 'same' };
  return { kind: 'independent', presentation: { ...current, positions } };
}

// Only the overview has independent absolute coordinates. A parent move in
// a structure may implicitly move children even when their point is unchanged.
// The caller must check the rendered symbol set and preview the merged layout
// before requesting separate approval against the current revision.
export function transferLayout(
  base: LayoutRevision,
  proposed: Presentation,
  current: LayoutRevision,
): LayoutTransfer {
  if (
    base.kind !== 'overview' ||
    base.version === 0 ||
    base.version !== base.latest ||
    current.version !== current.latest ||
    current.version <= base.version
  )
    return { kind: 'unsupported' };
  const { project, branch, commit, owner, kind } = base;
  const key = { project, branch, commit, owner, kind };
  try {
    const original = checkedLayout(base, key, proposed.sourceHash).presentation;
    const remote = checkedLayout(
      current,
      key,
      proposed.sourceHash,
    ).presentation;
    checkedLayout(
      { ...base, presentation: proposed },
      key,
      proposed.sourceHash,
    );
    if (!original || !remote) return { kind: 'unsupported' };
    return mergePositions(original, proposed, remote);
  } catch {
    return { kind: 'unsupported' };
  }
}
