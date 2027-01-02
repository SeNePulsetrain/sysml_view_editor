import { expect, it } from 'vitest';
import { previewLibraryChange } from './project-usage-preview';
import type { ProjectRevision } from './project-usage';

const id = (n: number) =>
  'aaaa0000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const revision = (i: number, version = 1) => ({
  project: id(i),
  commit: id(100 * i + version),
});
const file = (name: string, text = 'package Empty;') => ({
  name: name + '.sysml',
  text,
});
const entry = (
  ref: ProjectRevision,
  usages: ProjectRevision[] = [],
  documents = [file('source')],
) => ({ ...ref, documents, usages });
const root = revision(1),
  nextRoot = revision(1, 2);
const from = revision(2),
  to = revision(2, 2);
const oldHelper = revision(3),
  newHelper = revision(4);
const change = { from, to };
const before = { root, projects: [entry(root, [from]), entry(from)] };
const after = { root: nextRoot, projects: [entry(nextRoot, [to]), entry(to)] };

it('compares by project and original relative path across a pin change', () => {
  const first = {
    root,
    projects: [
      entry(root, [from]),
      entry(
        from,
        [oldHelper],
        [
          file('b'),
          file('nested/source', 'package First;'),
          file('same'),
          file('a'),
        ],
      ),
      entry(oldHelper),
    ],
  };
  const next = {
    root: nextRoot,
    projects: [
      entry(newHelper),
      entry(
        to,
        [newHelper],
        [file('same'), file('new'), file('nested/source', 'package Next;')],
      ),
      entry(nextRoot, [to]),
    ],
  };
  const delta = previewLibraryChange(first, next, change);
  expect(delta).toEqual({
    from,
    to,
    root: { kind: 'snapshots', from: root, to: nextRoot },
    direct: [root.project],
    indirect: [],
    files: [
      {
        project: from.project,
        added: ['new.sysml'],
        removed: ['a.sysml', 'b.sysml'],
        changed: ['nested/source.sysml'],
      },
      {
        project: oldHelper.project,
        added: [],
        removed: ['source.sysml'],
        changed: [],
      },
      {
        project: newHelper.project,
        added: ['source.sysml'],
        removed: [],
        changed: [],
      },
    ],
  });
  expect(JSON.stringify(delta)).not.toContain('package ');
  expect(JSON.stringify(delta)).not.toContain('libraries/');
  expect(
    previewLibraryChange(
      { ...first, projects: [...first.projects].reverse() },
      next,
      change,
    ),
  ).toEqual(delta);
  for (const item of [
    delta,
    delta.from,
    delta.to,
    delta.root,
    delta.direct,
    delta.indirect,
    delta.files,
    ...delta.files,
    ...delta.files.flatMap((row) => [row.added, row.removed, row.changed]),
  ])
    expect(Object.isFrozen(item)).toBe(true);
});

it('identifies direct and indirect consumers in a diamond, keeping each project once', () => {
  const left = revision(5),
    right = revision(6),
    above = revision(7);
  const graph = (
    version: number,
    target: ProjectRevision,
    owner: ProjectRevision,
  ) => {
    const a = revision(5, version),
      b = revision(6, version),
      c = revision(7, version);
    return {
      root: owner,
      projects: [
        entry(owner, [c, a]),
        entry(a, [target]),
        entry(c, [b]),
        entry(b, [target]),
        entry(target),
      ],
    };
  };
  const delta = previewLibraryChange(
    graph(1, from, root),
    graph(2, to, nextRoot),
    change,
  );
  expect(delta.direct).toEqual([left.project, right.project]);
  expect(delta.indirect).toEqual([root.project, above.project]);
  expect(delta.files).toEqual([]);
});

it('reports direct consumers of either revision once and gives direct precedence', () => {
  const a = revision(5),
    b = revision(5, 2);
  const first = {
    root,
    projects: [entry(root, [from, a]), entry(a, [from]), entry(from)],
  };
  const next = {
    root: nextRoot,
    projects: [entry(nextRoot, [b]), entry(b, [to]), entry(to)],
  };
  const delta = previewLibraryChange(first, next, change);
  expect(delta.direct).toEqual([root.project, a.project]);
  expect(delta.indirect).toEqual([]);
});

it('requires explicit simulation for a hypothetical root binding and preserves its base', () => {
  const simulated = { root, projects: [entry(root, [to]), entry(to)] };
  const initial = structuredClone(before);
  expect(() => previewLibraryChange(before, simulated, change)).toThrow(
    /commit/i,
  );
  const delta = previewLibraryChange(before, simulated, {
    ...change,
    simulateRoot: true,
  });
  expect(delta.root).toEqual({ kind: 'simulation', base: root });
  expect(delta.files).toEqual([]);
  expect(before).toEqual(initial);
  expect(() =>
    previewLibraryChange(before, after, { ...change, simulateRoot: true }),
  ).toThrow();
  expect(() =>
    previewLibraryChange(
      before,
      { root, projects: [entry(root, [to], [file('changed')]), entry(to)] },
      { ...change, simulateRoot: true },
    ),
  ).toThrow();
  expect(() =>
    previewLibraryChange(
      before,
      {
        root,
        projects: [entry(root, [to, newHelper]), entry(to), entry(newHelper)],
      },
      { ...change, simulateRoot: true },
    ),
  ).toThrow();
});

it('allows simulated root rebinding of a changed intermediate consumer only', () => {
  const a = revision(5),
    b = revision(5, 2),
    unrelated = revision(6),
    other = revision(6, 2);
  const first = {
    root,
    projects: [
      entry(root, [a, unrelated]),
      entry(unrelated),
      entry(a, [from]),
      entry(from),
    ],
  };
  const next = (extra: ProjectRevision) => ({
    root,
    projects: [
      entry(root, [extra, b]),
      entry(extra),
      entry(b, [to]),
      entry(to),
    ],
  });
  const simulation = { ...change, simulateRoot: true };
  expect(
    previewLibraryChange(first, next(unrelated), simulation).indirect,
  ).toEqual([root.project]);
  expect(() => previewLibraryChange(first, next(other), simulation)).toThrow();
});

it('rejects source or binding changes under an unchanged nested commit, including in simulation', () => {
  const a = revision(5),
    b = revision(5, 2),
    extra = revision(6);
  const first = {
    root,
    projects: [
      entry(root, [a, extra]),
      entry(extra),
      entry(a, [from]),
      entry(from),
    ],
  };
  const next = (
    owner: ProjectRevision,
    intermediate: ProjectRevision,
    docs = [file('source')],
  ) => ({
    root: owner,
    projects: [
      entry(owner, [intermediate, extra]),
      entry(intermediate, [to]),
      entry(to),
      entry(extra, [], docs),
    ],
  });
  expect(() => previewLibraryChange(first, next(nextRoot, a), change)).toThrow(
    /commit/i,
  );
  expect(() =>
    previewLibraryChange(
      first,
      next(nextRoot, b, [file('source', 'package Altered;')]),
      change,
    ),
  ).toThrow(/commit/i);
  expect(() =>
    previewLibraryChange(first, next(root, a), {
      ...change,
      simulateRoot: true,
    }),
  ).toThrow(/commit/i);
});

it('validates both complete graphs, exact selected pins and root identity', () => {
  for (const bad of [
    { from, to: from },
    { from, to: revision(3, 2) },
    { from: revision(2, 3), to },
    { from, to: revision(2, 3) },
    { from: root, to: nextRoot },
    { ...change, simulateRoot: 'yes' },
    { ...change, branch: 'main' },
  ]) {
    expect(() => previewLibraryChange(before, after, bad)).toThrow();
  }
  expect(() =>
    previewLibraryChange(
      { root, projects: [entry(root, [from])] },
      after,
      change,
    ),
  ).toThrow(/missing/i);
  expect(() =>
    previewLibraryChange(
      before,
      { ...after, projects: [...after.projects, entry(from)] },
      change,
    ),
  ).toThrow(/commit/i);
  expect(() =>
    previewLibraryChange(
      before,
      { root: oldHelper, projects: [entry(oldHelper, [to]), entry(to)] },
      change,
    ),
  ).toThrow();
  expect(() =>
    previewLibraryChange(
      before,
      { ...after, projects: [entry(nextRoot, [to]), entry(to, [nextRoot])] },
      change,
    ),
  ).toThrow(/cycle/i);
});
