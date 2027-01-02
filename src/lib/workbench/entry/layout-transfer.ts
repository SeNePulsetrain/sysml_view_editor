import { checkedLayout, type LayoutRevision } from './shared-view.ts';

type Presentation = NonNullable<LayoutRevision['presentation']>;
type Point = Presentation['positions'][string];
export type LayoutTransfer =
  | { kind: 'independent'; presentation: Presentation }
  | { kind: 'same' }
  | { kind: 'conflict'; symbols: string[] }
  | { kind: 'unsupported' };

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

export const maxLayoutSteps = 64;

function canCompare(base: LayoutRevision, current: LayoutRevision) {
  return (
    base.kind !== 'structure' &&
    Number.isSafeInteger(base.version) &&
    base.version > 0 &&
    base.version === base.latest &&
    Number.isSafeInteger(current.version) &&
    current.version === current.latest &&
    current.version > base.version &&
    current.version - base.version <= maxLayoutSteps
  );
}

function isStep(
  item: LayoutRevision,
  version: number,
  current: LayoutRevision,
) {
  return item.version === version && item.latest === current.version;
}

// The latest revision is already available. Fetch only the missing versions,
// stopping if a concurrent save changes the target during the comparison.
export async function readLayoutSteps(
  base: LayoutRevision,
  current: LayoutRevision,
  read: (version: number) => Promise<LayoutRevision>,
  signal: AbortSignal,
): Promise<readonly LayoutRevision[]> {
  if (!canCompare(base, current)) throw new Error('Unsupported layout range.');
  signal.throwIfAborted();
  const steps: LayoutRevision[] = [];
  for (let version = base.version + 1; version < current.version; version++) {
    const item = await read(version);
    signal.throwIfAborted();
    if (!isStep(item, version, current))
      throw new Error('Layout history changed.');
    steps.push(item);
  }
  return steps;
}

function mergePositions(
  original: Presentation,
  proposed: Presentation,
  current: Presentation,
  intermediate: readonly Presentation[],
): LayoutTransfer {
  const ids = Object.keys(current.positions);
  if (
    [original, proposed, ...intermediate].some(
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
    } else if (
      same(remote, base) &&
      intermediate.every((step) => same(step.positions[id]!, base))
    ) {
      positions[id] = { ...local };
      changed = true;
    } else symbols.push(id);
  }
  if (symbols.length) return { kind: 'conflict', symbols };
  if (!changed) return { kind: 'same' };
  return { kind: 'independent', presentation: { ...current, positions } };
}

// Both overview kinds use independent absolute coordinates. A parent move in
// a structure may implicitly move children even when their point is unchanged.
// The caller must check the rendered symbol set and preview the merged layout
// before requesting separate approval against the current revision.
export function transferLayout(
  base: LayoutRevision,
  proposed: Presentation,
  current: LayoutRevision,
  intermediates: readonly LayoutRevision[] = [],
): LayoutTransfer {
  if (
    !canCompare(base, current) ||
    intermediates.length !== current.version - base.version - 1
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
    const steps: Presentation[] = [];
    for (const [index, item] of intermediates.entries()) {
      if (!isStep(item, base.version + index + 1, current))
        return { kind: 'unsupported' };
      const { presentation } = checkedLayout(item, key, proposed.sourceHash);
      if (!presentation) return { kind: 'unsupported' };
      steps.push(presentation);
    }
    return mergePositions(original, proposed, remote, steps);
  } catch {
    return { kind: 'unsupported' };
  }
}
