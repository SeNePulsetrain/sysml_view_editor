import { test, vi, expect, afterEach } from 'vitest';
import { loadFlexo } from './flexo-client';

const id = (n: number) =>
  '22222222-2222-4222-8222-' + String(n).padStart(12, '0');
const text =
  'package Orchard {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n';
const project = { id: id(1), name: 'Orchard' };
const branch = { id: id(2), name: 'main' };
const base = { commit: id(3), text };
const mid = { commit: id(4), text: text.replace('8', '11') };
const ticket = id(6);
const snapshot = {
  project: project.id,
  branch: branch.id,
  commit: id(5),
  count: 11,
  pages: 1,
  text: text.replace('8', '13'),
};
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
async function load(previous: unknown, extra = {}) {
  vi.stubGlobal('fetch', async () =>
    Response.json({ ...snapshot, update: { previous, ticket }, ...extra }),
  );
  return loadFlexo({ project, branch }, signal);
}
test('opens a verified checkpoint comparison without save privileges', async () => {
  const result = await load([base, mid]);
  expect(result.snapshot?.update).toEqual({ ticket, previous: [base, mid] });
  expect(result.snapshot?.canRename).toBeUndefined();
});
test('refuses mixed privileges and malformed checkpoint histories', async () => {
  for (const previous of [
    [],
    [base, base],
    [{ ...base, commit: snapshot.commit }],
    [{ ...base, text: 'private' }],
    [base, { ...mid, text: base.text }],
    [base, { ...mid, extra: 'private' }],
    Array.from({ length: 5 }, (_, i) => ({
      commit: id(i + 24),
      text: text.replace('8', String(36 + i)),
    })),
  ]) {
    await expect(load(previous)).rejects.toThrow(
      'Flexo returned incomplete or mismatched data.',
    );
  }
  for (const flag of [
    'canRename',
    'canAppend',
    'canRetype',
    'canExtend',
    'canResolve',
  ]) {
    await expect(load([base], { [flag]: true })).rejects.toThrow(
      'Flexo returned incomplete or mismatched data.',
    );
  }
});
