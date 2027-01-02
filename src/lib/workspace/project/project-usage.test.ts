import { expect, it } from 'vitest';
import { sourceDigest, sourceLimits, validateDocuments } from './index';
import {
  readProjectRevision,
  readProjectSnapshot,
  resolveProjectSources,
  type ProjectRevision,
} from './project-usage';

const id = (i: number) =>
  'aa000000-aaaa-4aaa-bbbb-' + i.toString(16).padStart(12, '0');
const root = { project: id(1), commit: id(11) };
const left = { project: id(2), commit: id(12) };
const right = { project: id(3), commit: id(13) };
const shared = { project: id(4), commit: id(14) };
const upper = ({ project, commit }: ProjectRevision) => ({
  project: project.toUpperCase(),
  commit: commit.toUpperCase(),
});
const file = (name = 'common.sysml', text = 'package Common;') => ({
  name,
  text,
});
function snapshot(
  ref: ProjectRevision,
  usages: ProjectRevision[] = [],
  documents = [file()],
) {
  return { ...ref, documents, usages };
}
function load(...projects: unknown[]) {
  return resolveProjectSources({ root, projects });
}
const libraryPath =
  'libraries/' + left.project + '/' + left.commit + '/common.sysml';

it('loads a shared dependency once in deterministic order while retaining each source and owner', async () => {
  const owned = [
    file('system.sysml', 'package System { private import Parts::*; }\r\n'),
    file('a/views.sysml', 'package Views;'),
  ];
  const a = snapshot(upper(root), [upper(right), left], owned);
  const b = snapshot(
    left,
    [upper(shared)],
    [file('common.sysml', 'package Parts { private import Common::*; }')],
  );
  const c = snapshot(right, [shared], [file('common.sysml', 'package Notes;')]);
  const d = snapshot(upper(shared));
  const result = load(d, b, c, a);
  expect(result.revisions).toEqual([root, left, right, shared]);
  expect(result.documents).toEqual([
    ...owned,
    { ...b.documents[0], name: libraryPath },
    {
      ...c.documents[0],
      name: 'libraries/' + right.project + '/' + right.commit + '/common.sysml',
    },
    {
      ...d.documents[0],
      name:
        'libraries/' + shared.project + '/' + shared.commit + '/common.sysml',
    },
  ]);
  expect(result.origins).toEqual([
    ...owned.map(({ name }) => ({
      ...root,
      name,
      originalName: name,
      role: 'root',
    })),
    ...[left, right, shared].map(({ project, commit }) => ({
      project,
      commit,
      role: 'library',
      originalName: 'common.sysml',
      name: 'libraries/' + project + '/' + commit + '/common.sysml',
    })),
  ]);
  expect(validateDocuments(result.documents)).toEqual(result.documents);
  const shuffled = load({ ...a, usages: [left, right] }, c, d, b);
  expect(shuffled).toEqual(result);
  expect(await sourceDigest(shuffled.documents)).toEqual(
    await sourceDigest(result.documents),
  );
});

it('treats a new pin as a distinct source set even if library text did not change', async () => {
  const newer = { ...left, commit: id(32) };
  const resolve = (lib: ProjectRevision) =>
    load(snapshot(root, [lib]), snapshot(lib));
  expect(await sourceDigest(resolve(newer).documents)).not.toEqual(
    await sourceDigest(resolve(left).documents),
  );
});

it('copies and freezes the revision, source and origin data without altering the input', () => {
  const source = snapshot(upper(root), [upper(left)]);
  const original = structuredClone(source);
  const one = readProjectSnapshot(source);
  const all = load(source, snapshot(left));
  expect(source).toEqual(original);
  source.documents[0]!.text = 'changed';
  source.usages.length = 0;
  expect(one.documents[0]!.text).toBe(file().text);
  expect(one.usages).toEqual([left]);
  expect(all.documents[0]!.text).toBe(file().text);
  for (const value of [
    one,
    one.documents,
    one.usages,
    ...one.documents,
    ...one.usages,
    all,
    all.revisions,
    all.documents,
    all.origins,
    ...all.revisions,
    ...all.documents,
    ...all.origins,
  ]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
});

it('requires explicit project and commit UUIDs and closed snapshot data', () => {
  expect(readProjectRevision(upper(root))).toEqual(root);
  for (const ref of [
    { project: root.project },
    { ...root, commit: 'latest' },
    { ...root, commit: root.commit + '\n' },
    { ...root, branch: id(11) },
    { ...root, project: null },
  ]) {
    expect(() => readProjectRevision(ref)).toThrow();
    expect(() =>
      readProjectSnapshot({ ...snapshot(left), usages: [ref] }),
    ).toThrow();
  }
  for (const fields of [
    { usages: undefined },
    { documents: [] },
    { writable: true },
    { documents: [{ ...file(), role: 'root' }] },
  ]) {
    expect(() =>
      readProjectSnapshot({ ...snapshot(left), ...fields }),
    ).toThrow();
  }
  expect(() =>
    resolveProjectSources({
      root,
      projects: [snapshot(root)],
      url: 'untrusted',
    }),
  ).toThrow();
});

it('rejects duplicate dependencies, conflicting pins and cycles across UUID casing', () => {
  const newer = { ...shared, commit: id(91) };
  expect(() =>
    readProjectSnapshot(snapshot(root, [upper(left), left])),
  ).toThrow(/duplicate/i);
  expect(() => readProjectSnapshot(snapshot(root, [root]))).toThrow(/cycle/i);
  expect(() =>
    load(
      snapshot(root, [left]),
      snapshot(left, [shared]),
      snapshot(shared, [upper(root)]),
    ),
  ).toThrow(/cycle/i);
  expect(() =>
    load(
      snapshot(root, [left, right]),
      snapshot(left, [shared]),
      snapshot(right, [newer]),
      snapshot(shared),
    ),
  ).toThrow(/commit/i);
});

it('never silently chooses an alternative source version or adds an unrequested library', () => {
  expect(() => load(snapshot(left))).toThrow(/missing/i);
  expect(() => load(snapshot(root, [left]))).toThrow(/missing/i);
  expect(() =>
    load(snapshot(root, [left]), snapshot({ ...left, commit: shared.commit })),
  ).toThrow(/commit/i);
  expect(() => load(snapshot(root), snapshot(left))).toThrow(/unused/i);
  expect(() => load(snapshot(root), snapshot(upper(root)))).toThrow(
    /duplicate/i,
  );
  expect(() =>
    load(snapshot(root), snapshot({ ...root, commit: id(21) })),
  ).toThrow(/commit/i);
});

it('validates original library filenames before prefixing and checks the combined names', () => {
  const host = snapshot(root, [left]);
  for (const name of [
    '../leak.sysml',
    '/absolute.sysml',
    'C:/root.sysml',
    'a\\b.sysml',
    'a//b.sysml',
    'x.txt',
  ]) {
    expect(() => load(host, snapshot(left, [], [file(name)]))).toThrow();
  }
  expect(() =>
    load(snapshot(root, [left], [file(libraryPath)]), snapshot(left)),
  ).toThrow();
  expect(() =>
    load(
      snapshot(
        root,
        [left],
        [file(libraryPath.replace('libraries', 'LIBRARIES'))],
      ),
      snapshot(left),
    ),
  ).toThrow();
  expect(() =>
    readProjectSnapshot(
      snapshot(root, [], [file('Café.sysml'), file('Cafe\u0301.sysml')]),
    ),
  ).toThrow();
});

it('preserves a standalone root and rejects changes that resemble permission grants', () => {
  const owned = [file('a.sysml', 'package A;'), file('b.sysml', 'package B;')];
  const single = resolveProjectSources({
    root: upper(root),
    projects: [snapshot(root, [], owned)],
  });
  expect(single.documents).toEqual(owned);
  expect(single.revisions).toEqual([root]);
  expect(single.origins.every((origin) => origin.role === 'root')).toBe(true);
  expect(() => readProjectRevision({ ...root, writable: true })).toThrow();
  expect(() =>
    load(
      { ...snapshot(root), usages: [{ ...left, role: 'root' }] },
      snapshot(left),
    ),
  ).toThrow();
  expect(() =>
    resolveProjectSources({
      root: { ...root, branch: 'main' },
      projects: [snapshot(root)],
    }),
  ).toThrow();
});

it('bounds dependency depth and fan-out by the number of source files', () => {
  const pins = Array.from({ length: sourceLimits.files }, (_, i) => ({
    project: id(i + 1),
    commit: id(i + 11),
  }));
  const chain = pins.map((ref, i) => snapshot(ref, pins.slice(i + 1, i + 2)));
  const fanout = [
    snapshot(root, pins.slice(1)),
    ...pins.slice(1).map((ref) => snapshot(ref)),
  ];
  expect(load(...chain).revisions).toEqual(pins);
  expect(load(...fanout).revisions).toEqual(pins);
  expect(() =>
    load(...chain, snapshot({ project: id(50), commit: id(60) })),
  ).toThrow();
  expect(() => readProjectSnapshot(snapshot(root, pins))).toThrow();
  expect(() =>
    readProjectSnapshot(snapshot(root, [left, { ...left, commit: id(90) }])),
  ).toThrow(/commit/i);
});

it('keeps raw source content out of malformed-input errors', () => {
  const invalid = {
    ...file('broken.sysml', 'package OmittedFromErrors;'),
    extra: true,
  };
  expect(() => readProjectSnapshot(snapshot(root, [], [invalid]))).toThrow(
    /^Invalid project source snapshot\.$/,
  );
  expect(() =>
    load(snapshot(root, [], Array(sourceLimits.files).fill(invalid))),
  ).toThrow(/^Invalid project source snapshot\.$/);
  expect(() =>
    load(snapshot(root, [], [file('a'.repeat(1025) + '.sysml')])),
  ).toThrow();
  expect(() => load(snapshot(root, [], [file('\ud800.sysml')]))).toThrow();
  expect(load(snapshot(root, [], [file('💡.sysml')])).documents).toEqual([
    file('💡.sysml'),
  ]);
});

it('applies the workspace file and UTF-8 limits to the complete closure', () => {
  const files = Array.from({ length: sourceLimits.files - 1 }, (_, i) =>
    file(i + '.sysml', ''),
  );
  const host = snapshot(root, [left], files);
  expect(load(host, snapshot(left)).documents).toHaveLength(sourceLimits.files);
  expect(() =>
    load(host, snapshot(left, [], [file(), file('other.sysml')])),
  ).toThrow();
  const full = file('lib.sysml', 'ä'.repeat((sourceLimits.bytes - 2) / 2));
  expect(
    load(
      snapshot(root, [left], [file('main.sysml', 'aa')]),
      snapshot(left, [], [full]),
    ).documents,
  ).toHaveLength(2);
  expect(() =>
    load(
      snapshot(root, [left], [file('main.sysml', 'aaa')]),
      snapshot(left, [], [full]),
    ),
  ).toThrow(/5 MiB/);
});
