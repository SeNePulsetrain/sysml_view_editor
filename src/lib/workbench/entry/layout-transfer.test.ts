import { describe, expect, it } from 'vitest';
import { transferLayout } from './layout-transfer';
import type { LayoutRevision } from './shared-view';

type Presentation = NonNullable<LayoutRevision['presentation']>;
const start: Presentation = {
  sourceHash: 'a'.repeat(64),
  modelHash: 'b'.repeat(64),
  positions: {
    n0: { x: 10, y: 15 },
    n1: { x: 22, y: 33 },
    n2: { x: 44, y: 55 },
  },
};
function revision(
  version: number,
  presentation: Presentation | null = start,
): LayoutRevision {
  return {
    project: '11111111-1111-4111-8111-111111111111',
    branch: '22222222-2222-4222-8222-222222222222',
    commit: '33333333-3333-4333-8333-333333333333',
    owner: 'Plot',
    kind: 'overview',
    version,
    latest: version,
    presentation,
  };
}
const moved = (updates: Presentation['positions']) => ({
  ...start,
  positions: { ...start.positions, ...updates },
});
const local = moved({ n1: { x: 32.123456, y: 68 } });
const current = revision(3, moved({ n2: { x: -2, y: 80 } }));

describe('shared overview layout transfer', () => {
  it('combines disjoint moves in current symbol order without aliasing the inputs', () => {
    const before = revision(1);
    const remote = revision(4, {
      ...start,
      positions: {
        n2: { x: 55, y: 65 },
        n1: { x: 22, y: 33 },
        n0: { x: 10, y: 15 },
      },
    });
    const originals = structuredClone([before, local, remote]);
    const result = transferLayout(before, local, remote);
    expect(result.kind).toBe('independent');
    if (result.kind !== 'independent') throw new Error('Expected a draft');
    const { positions } = result.presentation;
    expect(Object.keys(positions)).toEqual(['n2', 'n1', 'n0']);
    expect(positions).toEqual({
      n2: { x: 55, y: 65 },
      n1: { x: 32.123456, y: 68 },
      n0: { x: 10, y: 15 },
    });
    for (const id of Object.keys(positions)) {
      expect(positions[id]).not.toBe(before.presentation?.positions[id]);
      expect(positions[id]).not.toBe(local.positions[id]);
      expect(positions[id]).not.toBe(remote.presentation?.positions[id]);
    }
    expect([before, local, remote]).toEqual(originals);
  });
  it('retains a coincident move alongside independent changes, with no draft for an already applied move', () => {
    const remote = revision(
      2,
      moved({ n1: { x: 32.123456, y: 68 }, n2: { x: 11, y: 75 } }),
    );
    expect(transferLayout(revision(1), local, remote)).toEqual({
      kind: 'same',
    });
    const both = moved({ n1: { x: 32.123456, y: 68 }, n0: { x: 4, y: 3 } });
    expect(transferLayout(revision(1), both, remote)).toEqual({
      kind: 'independent',
      presentation: moved({
        n1: { x: 32.123456, y: 68 },
        n2: { x: 11, y: 75 },
        n0: { x: 4, y: 3 },
      }),
    });
  });
  it('conflicts on the entire point, even when the editors changed different axes', () => {
    const left = moved({
      n0: { x: 0, y: 15 },
      n1: { x: 22, y: 68 },
      n2: { x: 55, y: 77 },
    });
    const other = revision(
      2,
      moved({ n0: { x: 10, y: 88 }, n1: { x: 32, y: 33 } }),
    );
    expect(transferLayout(revision(1), left, other)).toEqual({
      kind: 'conflict',
      symbols: ['n0', 'n1'],
    });
  });
  it('refuses old selections, missing positions, stale models and nested layouts', () => {
    const base = revision(1);
    const wrongId = '44444444-4444-4444-8444-444444444444';
    for (const invalid of [
      revision(1),
      revision(0, null),
      { ...current, latest: 4 },
      { ...current, project: wrongId },
      { ...current, branch: wrongId },
      { ...current, commit: wrongId },
      { ...current, owner: 'Other' },
      { ...current, kind: 'structure' as const },
      revision(2, { ...start, sourceHash: 'c'.repeat(64) }),
      revision(2, { ...start, modelHash: 'c'.repeat(64) }),
      revision(2, { ...start, positions: { n0: { x: 1, y: 2 } } }),
      revision(2, {
        ...start,
        positions: {
          n0: { x: 0, y: 1 },
          n1: { x: 1, y: 2 },
          n3: { x: 7, y: 8 },
        },
      }),
      revision(2, moved({ n2: { x: Number.NaN, y: 0 } })),
    ])
      expect(transferLayout(base, local, invalid)).toEqual({
        kind: 'unsupported',
      });
    for (const invalid of [
      revision(0, null),
      { ...base, latest: 2 },
      revision(5),
      revision(1, null),
    ])
      expect(transferLayout(invalid, local, current)).toEqual({
        kind: 'unsupported',
      });
    expect(
      transferLayout({ ...base, kind: 'structure' }, local, {
        ...current,
        kind: 'structure',
      }),
    ).toEqual({ kind: 'unsupported' });
  });
  it('rejects invalid proposals even if all other coordinates match', () => {
    for (const bad of [
      { ...local, modelHash: 'c'.repeat(64) },
      { ...local, sourceHash: 'c'.repeat(64) },
      { ...local, positions: {} },
      moved({ n4: { x: 1, y: 2 } }),
      moved({ n1: { x: 1e8, y: 22 } }),
    ])
      expect(transferLayout(revision(1), bad, current)).toEqual({
        kind: 'unsupported',
      });
  });
});
